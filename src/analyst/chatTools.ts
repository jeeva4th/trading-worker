import { CouncilDecision, MultiAgentTradingCouncil } from '../agents/tradingCouncil';
import { PerformanceAnalyticsEngine, PerformanceReport } from '../analytics/performanceEngine';
import { ExchangeConnector } from '../connectors/exchange';
import { MtfContext } from '../engine/confluenceEngine';
import { DEFAULT_WATCHLIST, PaperTrader, PaperWorkerState } from '../engine/paperTrader';
import { TechnicalIndicators } from '../indicators';
import { buildSharedMarketContext, SharedMarketContext } from '../intelligence/marketContext';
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
  patterns: PatternScanReport | null;
  mtfMatrix: Array<{ timeframe: string; bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL'; rsi: number; adx: number }>;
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
        patterns: null,
        mtfMatrix: []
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
        openPositions: workerState.positions || []
      }
    );
    toolsUsed.push({
      tool: '6AgentCouncil',
      status: 'OK',
      detail: `${council.action} (${council.consensusScore}/100, ${council.regime.detailedRegime})`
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
      patterns,
      mtfMatrix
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
      detail: `${workerState.trades?.length || 0} trades · ${learningState.totalTradesObserved} learned`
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

    const primary = await this.researchAsset(
      intent.primaryAsset.symbol,
      intent.timeframe,
      intent.primaryAsset.exchangeHint,
      workerState,
      macroNews,
      toolsUsed,
      !intent.isGreeting && !intent.askedConceptOnly
    );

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
      macroNews
    };
  }
}
