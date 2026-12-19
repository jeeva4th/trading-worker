import { CouncilDecision, MultiAgentTradingCouncil } from '../agents/tradingCouncil';
import { BullBearDebateResult, runBullBearDebate } from '../agents/bullBearDebate';
import { PerformanceAnalyticsEngine, PerformanceReport } from '../analytics/performanceEngine';
import { BacktestResult, OrderRecord, Position, TradeRecord } from '../types';
import { ExchangeConnector } from '../connectors/exchange';
import { MtfContext } from '../engine/confluenceEngine';
import { DEFAULT_WATCHLIST, PaperTrader, PaperWorkerState } from '../engine/paperTrader';
import { TechnicalIndicators } from '../indicators';
import { buildSharedMarketContext, SharedMarketContext } from '../intelligence/marketContext';
import { getMarketSessionStatus, MarketSessionStatus } from '../intelligence/marketRegime';
import { LearningCenterPayload } from '../learning/learningCoordinator';
import { EconomicNewsEngine, MacroNewsSnapshot } from '../news';
import { Candle } from '../types';
import { ParsedUserIntent } from './nluMemory';
import { PatternAnalyzer, PatternScanReport } from './patternAnalyzer';

export interface ChatToolTrace {
  tool: string;
  status: 'OK' | 'SKIPPED' | 'UNAVAILABLE';
  detail: string;
}

export interface AssetResearchBundle {
  symbol: string;
  timeframe: string;
  exchangeHint: string;
  dataAvailable: boolean;
  dataError?: string;
  candleCount: number;
  lastTimestamp: number | null;
  isStale: boolean;
  price: number;
  change24hPct: number;
  context: SharedMarketContext | null;
  council: CouncilDecision | null;
  debate: BullBearDebateResult | null;
  patterns: PatternScanReport | null;
  mtfMatrix: Array<{ timeframe: string; bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL'; rsi: number; adx: number }>;
  sessionStatus: MarketSessionStatus;
}

export interface EnrichedOpenPosition {
  symbol: string;
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  currentPrice: number;
  quantity: number;
  stopLoss: number | null;
  takeProfit: number | null;
  unrealizedPnl: number;
  notionalUsd: number;
  dollarRiskToSl: number;
  status: string;
  timeframe: string;
}

export interface RiskExposureSummary {
  equity: number;
  availableCapital: number;
  totalNotionalExposure: number;
  exposurePercent: number;
  totalDollarRiskToSl: number;
  riskPercentOfEquity: number;
  realizedPnl: number;
  unrealizedPnl: number;
  dailyPnl: number;
  dailyTradesCount: number;
  consecutiveLosses: number;
  dailyLossLimitHit: boolean;
  emergencyShutdown: boolean;
  cooldownUntil: number | null;
  killSwitchReason: string | null;
}

export interface DailySessionSummary {
  dayKey: string;
  tradesCount: number;
  wins: number;
  losses: number;
  realizedPnl: number;
  trades: TradeRecord[];
  rejectionsCount: number;
  recentRejections: Array<{ symbol: string; timeframe: string; side: string; score: number; reason: string }>;
}

export interface WatchlistPick {
  symbol: string;
  action: string;
  score: number;
  verdict: string;
  regime: string;
  price: number;
  reason: string;
}

export interface ChatResearchContext {
  toolsUsed: ChatToolTrace[];
  thinkingSteps: string[];
  primary: AssetResearchBundle;
  secondary?: AssetResearchBundle | null;
  watchlistPicks: WatchlistPick[];
  workerState: PaperWorkerState;
  performance: PerformanceReport;
  learningState: LearningCenterPayload;
  macroNews: MacroNewsSnapshot | null;
  openPositions: EnrichedOpenPosition[];
  pendingOrders: OrderRecord[];
  riskExposure: RiskExposureSummary;
  dailySummary: DailySessionSummary;
}

function getHigherTf(tf: string): string {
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
    default:
      return '1d';
  }
}

export class AutonomousResearchToolbox {
  constructor(
    private exchange: ExchangeConnector,
    private paperTrader: PaperTrader,
    private newsEngine: EconomicNewsEngine
  ) {}

  async researchAsset(
    symbol: string,
    timeframe: string,
    exchangeHint: string,
    workerState: PaperWorkerState,
    macroNews: MacroNewsSnapshot | null,
    toolsUsed: ChatToolTrace[],
    includeMtf = true
  ): Promise<AssetResearchBundle> {
    let candles: Candle[] = [];
    let dataError: string | undefined;
    try {
      candles = await this.exchange.fetchCandles(symbol, timeframe, 250);
    } catch (e: any) {
      dataError = e?.message || `No live feed for ${symbol} (${exchangeHint})`;
    }

    const sessionStatus = getMarketSessionStatus(symbol, Date.now());
    if (!candles || candles.length < 30) {
      toolsUsed.push({
        tool: `MarketData(${symbol} ${timeframe})`,
        status: 'UNAVAILABLE',
        detail: dataError || `Insufficient candles (${candles?.length || 0})`
      });
      return {
        symbol,
        timeframe,
        exchangeHint,
        dataAvailable: false,
        dataError: dataError || `Market data unavailable for ${symbol} on ${timeframe}`,
        candleCount: candles?.length || 0,
        lastTimestamp: candles?.length ? candles[candles.length - 1].timestamp : null,
        isStale: true,
        price: 0,
        change24hPct: 0,
        context: null,
        council: null,
        debate: null,
        patterns: null,
        mtfMatrix: [],
        sessionStatus
      };
    }

    const lastBar = candles[candles.length - 1];
    const ageMs = Date.now() - lastBar.timestamp;
    const isStale = ageMs > 1000 * 60 * 60 * 6; // > 6 hours old
    const prev24 = candles[Math.max(0, candles.length - 25)];
    const change24hPct = prev24.close > 0 ? ((lastBar.close - prev24.close) / prev24.close) * 100 : 0;

    toolsUsed.push({
      tool: `MarketData(${symbol} ${timeframe})`,
      status: 'OK',
      detail: `${candles.length} bars · Last @ ${new Date(lastBar.timestamp).toISOString()}${isStale ? ' (HISTORICAL/STALE)' : ''}`
    });

    const mtfMatrix: AssetResearchBundle['mtfMatrix'] = [];
    let mtfCtx: MtfContext | null = null;
    if (includeMtf) {
      const tfs = ['15m', '1h', '4h', '1d'];
      const htf = getHigherTf(timeframe);
      for (const tf of tfs) {
        try {
          const c = tf === timeframe ? candles : await this.exchange.fetchCandles(symbol, tf, 120);
          if (c.length >= 30) {
            const e20 = TechnicalIndicators.getEMA(c, 20);
            const e50 = TechnicalIndicators.getEMA(c, 50);
            const rsiL = TechnicalIndicators.getRSI(c, 14);
            const adxL = TechnicalIndicators.getADX(c, 14);
            const lastC = c[c.length - 1].close;
            const v20 = e20[e20.length - 1] ?? lastC;
            const v50 = e50[e50.length - 1] ?? lastC;
            const bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
              lastC > v20 && v20 >= v50 ? 'BULLISH' : lastC < v20 && v20 <= v50 ? 'BEARISH' : 'NEUTRAL';
            mtfMatrix.push({
              timeframe: tf,
              bias,
              rsi: Number((rsiL[rsiL.length - 1] ?? 50).toFixed(1)),
              adx: Number((adxL[adxL.length - 1]?.adx ?? 20).toFixed(1))
            });
            if (tf === htf) mtfCtx = { higherTimeframe: tf, bias };
          }
        } catch {
          // Skip unavailable TF
        }
      }
      if (mtfMatrix.length > 0) {
        toolsUsed.push({ tool: 'MultiTimeframeMatrix', status: 'OK', detail: mtfMatrix.map(m => `${m.timeframe}:${m.bias}`).join(' ') });
      }
    }

    const sbBridge = this.paperTrader.getSuperBrainBridge();
    sbBridge.scheduleRefresh(symbol, timeframe, candles);
    const superBrain = sbBridge.getCachedDecision(symbol, timeframe);
    const hyperliquidCoin = sbBridge.getCachedHyperliquidCoin(symbol);
    const alphalensIc = sbBridge.getCachedAlphalens(symbol, timeframe);
    const backtestPy = sbBridge.getCachedBacktestPy(symbol, timeframe);
    const edgarFilings = sbBridge.getCachedEdgar(symbol);

    const context = buildSharedMarketContext(candles, symbol, workerState.settings, macroNews, false);
    const council = new MultiAgentTradingCouncil(workerState.settings).evaluate(
      candles,
      symbol,
      mtfCtx,
      macroNews,
      false,
      {
        equity: workerState.equity,
        availableCash: workerState.cashBalance,
        openPositions: workerState.positions || [],
        superBrain,
        hyperliquidCoin,
        alphalensIc,
        backtestPy,
        edgarFilings
      }
    );
    toolsUsed.push({
      tool: '6AgentCouncil',
      status: 'OK',
      detail: `${council.action} (${council.consensusScore}/100, ${council.regime.detailedRegime})`
    });
    if (superBrain) {
      toolsUsed.push({
        tool: 'SuperBrain5Repo',
        status: 'OK',
        detail: `${superBrain.final_action} (${superBrain.ensemble_score}/100, ${superBrain.regime})`
      });
    }
    if (hyperliquidCoin) {
      toolsUsed.push({
        tool: 'HyperliquidPerps',
        status: 'OK',
        detail: `${hyperliquidCoin.coin} $${hyperliquidCoin.markPx.toFixed(2)} · Fund ${(hyperliquidCoin.funding * 100).toFixed(4)}%`
      });
    }
    if (alphalensIc) {
      const bf = alphalensIc.factors[alphalensIc.bestFactor];
      toolsUsed.push({
        tool: 'AlphalensIC',
        status: 'OK',
        detail: `${alphalensIc.bestFactor} IC=${bf ? bf.ic.toFixed(3) : '0.000'}`
      });
    }
    if (backtestPy) {
      toolsUsed.push({
        tool: 'BacktestPy',
        status: 'OK',
        detail: `Sharpe ${backtestPy.metrics.sharpeRatio.toFixed(2)} · PF ${backtestPy.metrics.profitFactor.toFixed(2)}`
      });
    }
    if (edgarFilings && edgarFilings.filings.length > 0) {
      toolsUsed.push({
        tool: 'EdgarFilings',
        status: 'OK',
        detail: `${edgarFilings.ticker} (${edgarFilings.filings.length} filings)`
      });
    }

    const debate = runBullBearDebate(candles, symbol, timeframe);
    toolsUsed.push({
      tool: 'BullBearDebate',
      status: 'OK',
      detail: `${debate.verdict} (net ${debate.netConviction}, riskGate=${debate.riskGatePassed})`
    });

    const patterns = PatternAnalyzer.analyze(candles, symbol, timeframe);
    toolsUsed.push({
      tool: 'ChartPatternEngine',
      status: 'OK',
      detail: `${patterns.patterns.length} patterns detected`
    });

    return {
      symbol,
      timeframe,
      exchangeHint,
      dataAvailable: true,
      candleCount: candles.length,
      lastTimestamp: lastBar.timestamp,
      isStale,
      price: lastBar.close,
      change24hPct: Number(change24hPct.toFixed(2)),
      context,
      council,
      debate,
      patterns,
      mtfMatrix,
      sessionStatus
    };
  }

  async gather(intent: ParsedUserIntent): Promise<ChatResearchContext> {
    const toolsUsed: ChatToolTrace[] = [];
    const thinkingSteps: string[] = [];

    const workerState = this.paperTrader.getState();
    const performance = PerformanceAnalyticsEngine.analyze(workerState.trades || [], workerState.initialBalance || 10000);
    const learningState = this.paperTrader.getLearningCenterState();

    toolsUsed.push({
      tool: 'BotDatabase & LearningStore',
      status: 'OK',
      detail: `${workerState.trades?.length || 0} trades · ${workerState.positions?.length || 0} open · ${learningState.totalTradesObserved} learned`
    });

    // Enrich open positions with live/latest price & risk-to-SL
    const openPositions: EnrichedOpenPosition[] = [];
    let totalNotional = 0;
    let totalDollarRisk = 0;
    let totalUnrealized = 0;
    for (const pos of workerState.positions || []) {
      let curPx = pos.symbol === workerState.symbol && workerState.lastPrice > 0 ? workerState.lastPrice : pos.entryPrice;
      try {
        const latestBars = await this.exchange.fetchCandles(pos.symbol, pos.timeframe || workerState.timeframe || '15m', 2);
        if (latestBars.length > 0) curPx = latestBars[latestBars.length - 1].close;
      } catch {
        // fallback to lastPrice/entryPrice
      }
      const isShort = pos.side === 'SHORT';
      const uPnl = (isShort ? pos.entryPrice - curPx : curPx - pos.entryPrice) * pos.amount;
      const notional = curPx * pos.amount;
      const riskToSl = pos.stopLoss ? Math.abs(pos.entryPrice - pos.stopLoss) * pos.amount : 0;
      totalNotional += notional;
      totalDollarRisk += riskToSl;
      totalUnrealized += uPnl;
      openPositions.push({
        symbol: pos.symbol,
        direction: isShort ? 'SELL' : 'BUY',
        entryPrice: pos.entryPrice,
        currentPrice: curPx,
        quantity: pos.amount,
        stopLoss: pos.stopLoss ?? null,
        takeProfit: pos.takeProfit ?? null,
        unrealizedPnl: Number(uPnl.toFixed(2)),
        notionalUsd: Number(notional.toFixed(2)),
        dollarRiskToSl: Number(riskToSl.toFixed(2)),
        status: pos.breakEvenActivated ? 'OPEN (BE Active)' : pos.partialTpTaken ? 'OPEN (Partial TP)' : 'OPEN',
        timeframe: pos.timeframe || workerState.timeframe || '15m'
      });
    }

    const pendingOrders = (workerState.orders || []).filter(o => o.status === 'PENDING');
    const rs = workerState.riskState;
    const equity = Math.max(workerState.equity || workerState.cashBalance || 1, 1);
    const riskExposure: RiskExposureSummary = {
      equity: workerState.equity,
      availableCapital: workerState.cashBalance,
      totalNotionalExposure: Number(totalNotional.toFixed(2)),
      exposurePercent: Number(((totalNotional / equity) * 100).toFixed(2)),
      totalDollarRiskToSl: Number(totalDollarRisk.toFixed(2)),
      riskPercentOfEquity: Number(((totalDollarRisk / equity) * 100).toFixed(2)),
      realizedPnl: Number(performance.netPnl.toFixed(2)),
      unrealizedPnl: Number(totalUnrealized.toFixed(2)),
      dailyPnl: rs?.dailyPnl ?? 0,
      dailyTradesCount: rs?.dailyTradesCount ?? 0,
      consecutiveLosses: rs?.consecutiveLosses ?? 0,
      dailyLossLimitHit: Boolean(rs?.dailyLossLimitHit),
      emergencyShutdown: Boolean(rs?.emergencyShutdown),
      cooldownUntil: rs?.cooldownUntil ?? null,
      killSwitchReason: rs?.killSwitchReason ?? null
    };

    const todayKey = new Date().toISOString().slice(0, 10);
    const todayStart = Date.parse(`${todayKey}T00:00:00.000Z`);
    const todayTrades = (workerState.trades || []).filter(t => (t.exitTime || t.entryTime) >= todayStart);
    const todayRej = (workerState.rejectedSetups || []).filter(rj => rj.timestamp >= todayStart);
    const dailySummary: DailySessionSummary = {
      dayKey: todayKey,
      tradesCount: todayTrades.length,
      wins: todayTrades.filter(t => t.pnl >= 0).length,
      losses: todayTrades.filter(t => t.pnl < 0).length,
      realizedPnl: Number(todayTrades.reduce((acc, t) => acc + t.pnl, 0).toFixed(2)),
      trades: todayTrades,
      rejectionsCount: todayRej.length,
      recentRejections: todayRej.slice(0, 5).map(rj => ({
        symbol: rj.symbol,
        timeframe: rj.timeframe,
        side: rj.side,
        score: rj.score,
        reason: rj.reasons?.[0] || 'Filtered'
      }))
    };

    toolsUsed.push({
      tool: 'PositionsOrdersRisk',
      status: 'OK',
      detail: `${openPositions.length} open pos · ${pendingOrders.length} pending orders · Today ${dailySummary.tradesCount} trades ($${dailySummary.realizedPnl})`
    });

    let macroNews: MacroNewsSnapshot | null = null;
    if (intent.askedNews || intent.askedFullAnalysis || intent.askedPriceAction) {
      try {
        macroNews = await this.newsEngine.getMacroSnapshot();
        if (macroNews) {
          toolsUsed.push({
            tool: 'FinancialNewsEngine',
            status: 'OK',
            detail: `${macroNews.headlines.length} macro headlines (${macroNews.overallRegime})`
          });
        }
      } catch {
        toolsUsed.push({ tool: 'FinancialNewsEngine', status: 'UNAVAILABLE', detail: 'RSS feed unreachable' });
      }
    }

    thinkingSteps.push(`Resolved intent for ${intent.primaryAsset.symbol} (${intent.timeframe}, ${intent.primaryAsset.exchangeHint})`);

    const needsMarketResearch =
      intent.askedFullAnalysis ||
      intent.askedMtf ||
      intent.askedLiquidity ||
      intent.askedLevels ||
      intent.askedPatterns ||
      intent.askedPriceAction ||
      intent.askedDataHealth ||
      intent.askedWhyDecision ||
      intent.askedAgentsStatus ||
      intent.askedCompare ||
      (!intent.askedOpenPositions &&
        !intent.askedPendingOrders &&
        !intent.askedRiskExposure &&
        !intent.askedDailyReport &&
        !intent.askedRecentLosses &&
        !intent.askedBestAsset &&
        !intent.askedSupportedAssets);

    const primary: AssetResearchBundle = needsMarketResearch
      ? await this.researchAsset(
          intent.primaryAsset.symbol,
          intent.timeframe,
          intent.primaryAsset.exchangeHint,
          workerState,
          macroNews,
          toolsUsed,
          !intent.isGreeting && !intent.askedConceptOnly
        )
      : {
          symbol: intent.primaryAsset.symbol,
          timeframe: intent.timeframe,
          exchangeHint: intent.primaryAsset.exchangeHint,
          dataAvailable: false,
          candleCount: 0,
          lastTimestamp: null,
          isStale: false,
          price: 0,
          change24hPct: 0,
          context: null,
          council: null,
          debate: null,
          patterns: null,
          mtfMatrix: [],
          sessionStatus: getMarketSessionStatus(intent.primaryAsset.symbol, Date.now())
        };

    let secondary: AssetResearchBundle | null = null;
    if (intent.askedCompare && intent.symbols[1]) {
      secondary = await this.researchAsset(
        intent.symbols[1],
        intent.timeframe,
        'Comparison Asset',
        workerState,
        macroNews,
        toolsUsed,
        false
      );
    }

    const watchlistPicks: WatchlistPick[] = [];
    if (intent.askedBestAsset) {
      const scanList = (workerState.watchlist?.length ? workerState.watchlist : DEFAULT_WATCHLIST).slice(0, 6);
      for (const sym of scanList) {
        try {
          const c = await this.exchange.fetchCandles(sym, intent.timeframe, 150);
          if (c.length >= 50) {
            const dec = new MultiAgentTradingCouncil(workerState.settings).evaluate(c, sym, null, macroNews, false);
            watchlistPicks.push({
              symbol: sym,
              action: dec.action,
              score: dec.consensusScore,
              verdict: dec.verdict,
              regime: dec.regime.detailedRegime,
              price: c[c.length - 1].close,
              reason: dec.summary
            });
          }
        } catch {
          // Skip failed symbol
        }
      }
      watchlistPicks.sort((a, b) => b.score - a.score);
      toolsUsed.push({ tool: 'WatchlistScanner', status: 'OK', detail: `Scanned ${watchlistPicks.length} assets` });
    }

    if (intent.askedFno) {
      toolsUsed.push({
        tool: 'OptionsChainProvider',
        status: 'UNAVAILABLE',
        detail: 'Live Options Chain / OI / PCR / IV feed not connected in current exchange connectors'
      });
    }

    thinkingSteps.push(`Completed ${toolsUsed.filter(t => t.status === 'OK').length} tool calls with verified timestamps`);

    return {
      toolsUsed,
      thinkingSteps,
      primary,
      secondary,
      watchlistPicks,
      workerState,
      performance,
      learningState,
      macroNews,
      openPositions,
      pendingOrders,
      riskExposure,
      dailySummary
    };
  }
}
