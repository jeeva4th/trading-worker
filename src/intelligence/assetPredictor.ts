import { ExchangeConnector } from '../connectors/exchange';
import { isIndianMarketSymbol } from '../connectors/indianMarket';
import { MultiAgentTradingCouncil, CouncilDecision } from '../agents/tradingCouncil';
import { MtfContext } from '../engine/confluenceEngine';
import { TechnicalIndicators } from '../indicators';
import {
  EconomicNewsEngine,
  getAssetBucket,
  MacroNewsSnapshot,
  NewsScope,
  ScoredNewsItem
} from '../news/economicNewsEngine';
import { Candle, SignalType, StrategySettings } from '../types';

export interface ScopedNewsImpact {
  scope: NewsScope;
  score: number; // -100 to +100
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  headlineCount: number;
  topDrivers: string[];
}

export interface AssetPrediction {
  symbol: string;
  bucket: 'gold' | 'crypto' | 'india';
  market: 'INDIA' | 'COMMODITIES' | 'CRYPTO' | 'FOREX';
  timeframe: string;
  mode: 'FULL_MULTI_AGENT' | 'NEWS_ONLY';
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  action: SignalType;
  confidence: number; // 0 to 100
  currentPrice: number | null;
  kalmanFairPrice: number | null;
  targetPrice: number | null;
  stopLoss: number | null;
  expectedMovePct: number;
  internationalNews: ScopedNewsImpact;
  localNews: ScopedNewsImpact;
  combinedNewsScore: number; // -100 to +100
  agentConsensus: {
    score: number;
    verdict: 'CLEAN' | 'OK' | 'RISKY' | 'DANGER';
    regime: string;
    supportingAgents: string[];
    opposingAgents: string[];
    vetoReasons: string[];
    topReasons: string[];
  };
  summary: string;
  generatedAt: number;
}

export interface MarketPredictionReport {
  generatedAt: number;
  timeframe: string;
  macroRegime: string;
  regimeSummary: string;
  internationalSummary: ScopedNewsImpact;
  localSummary: ScopedNewsImpact;
  predictions: AssetPrediction[];
  topBullish: string[];
  topBearish: string[];
}

export const DEFAULT_PREDICTION_ASSETS = [
  'XAU/USD',
  'BTC/USDT',
  'ETH/USDT',
  'SOL/USDT',
  'NIFTY50',
  'BANKNIFTY',
  'SENSEX'
];

function resolveMarketLabel(symbol: string): AssetPrediction['market'] {
  const upper = symbol.trim().toUpperCase();
  if (isIndianMarketSymbol(upper)) return 'INDIA';
  if (upper.includes('XAU') || upper.includes('GOLD') || upper.includes('XAG')) return 'COMMODITIES';
  if (/^(EUR|GBP|USD|JPY|AUD|CAD|CHF)/.test(upper) && !upper.includes('USDT')) return 'FOREX';
  return 'CRYPTO';
}

function computeScopedNewsForAsset(
  symbol: string,
  scope: NewsScope,
  headlines: ScoredNewsItem[]
): ScopedNewsImpact {
  const bucket = getAssetBucket(symbol);
  const scoreKey = bucket === 'gold' ? 'goldScore' : bucket === 'india' ? 'indiaScore' : 'cryptoScore';
  const scoped = headlines.filter(h => h.scope === scope);
  const relevant = scoped.filter(h => h[scoreKey] !== 0);

  if (relevant.length === 0) {
    return {
      scope,
      score: 0,
      bias: 'NEUTRAL',
      headlineCount: scoped.length,
      topDrivers: scoped.slice(0, 2).map(h => `[${h.source}] ${h.title.slice(0, 85)}`)
    };
  }

  const weightedSum = relevant.reduce((sum, item) => sum + item[scoreKey] * item.weight, 0);
  const totalWeight = relevant.reduce((sum, item) => sum + item.weight, 0);
  const score = totalWeight > 0
    ? Math.max(-100, Math.min(100, Math.round(weightedSum / Math.max(1.2, totalWeight))))
    : 0;
  const bias: ScopedNewsImpact['bias'] = score >= 15 ? 'BULLISH' : score <= -15 ? 'BEARISH' : 'NEUTRAL';

  const topDrivers = [...relevant]
    .sort((a, b) => Math.abs(b[scoreKey] * b.weight) - Math.abs(a[scoreKey] * a.weight))
    .slice(0, 3)
    .map(i => `${i[scoreKey] > 0 ? '+' : ''}${i[scoreKey]} [${i.catalyst}] ${i.title.slice(0, 85)}`);

  return {
    scope,
    score,
    bias,
    headlineCount: scoped.length,
    topDrivers
  };
}

function computeOverallScopeSummary(scope: NewsScope, snapshot: MacroNewsSnapshot): ScopedNewsImpact {
  const existing = scope === 'INTERNATIONAL'
    ? snapshot.scopeBreakdown?.international
    : snapshot.scopeBreakdown?.local;

  if (existing) {
    return {
      scope,
      score: existing.score,
      bias: existing.bias,
      headlineCount: existing.count,
      topDrivers: existing.topDrivers
    };
  }

  const scoped = snapshot.headlines.filter(h => (h.scope || 'INTERNATIONAL') === scope);
  return {
    scope,
    score: 0,
    bias: 'NEUTRAL',
    headlineCount: scoped.length,
    topDrivers: scoped.slice(0, 2).map(h => h.title.slice(0, 85))
  };
}

/**
 * Multi-Agent Asset Predictor combining the 15-agent Trading Council
 * with International & Local news intelligence.
 */
export class AssetPredictor {
  private exchange: ExchangeConnector;
  private newsEngine: EconomicNewsEngine;
  private council: MultiAgentTradingCouncil;

  constructor(
    exchange: ExchangeConnector,
    newsEngine: EconomicNewsEngine,
    settings: Partial<StrategySettings> = {}
  ) {
    this.exchange = exchange;
    this.newsEngine = newsEngine;
    this.council = new MultiAgentTradingCouncil(settings);
  }

  async predictAsset(
    symbol: string,
    timeframe = '1h',
    options?: {
      newsSnapshot?: MacroNewsSnapshot;
      candles?: Candle[];
      mtf?: MtfContext | null;
    }
  ): Promise<AssetPrediction> {
    const now = Date.now();
    const bucket = getAssetBucket(symbol);
    const market = resolveMarketLabel(symbol);
    const newsSnapshot = options?.newsSnapshot ?? await this.newsEngine.getMacroSnapshot(false);

    const internationalNews = computeScopedNewsForAsset(symbol, 'INTERNATIONAL', newsSnapshot.headlines);
    const localNews = computeScopedNewsForAsset(symbol, 'LOCAL', newsSnapshot.headlines);

    // Weight international vs local news depending on asset market
    const intlWeight = market === 'INDIA' ? 0.45 : 0.78;
    const localWeight = market === 'INDIA' ? 0.55 : 0.22;
    const combinedNewsScore = Math.round(internationalNews.score * intlWeight + localNews.score * localWeight);

    let candles: Candle[] = options?.candles ?? [];
    if (!options?.candles) {
      try {
        candles = await this.exchange.fetchCandles(symbol, timeframe, 220);
      } catch {
        candles = [];
      }
    }

    let mtf = options?.mtf ?? null;
    if (!mtf && candles.length >= 48) {
      try {
        const htf = timeframe === '15m' ? '1h' : timeframe === '1h' ? '4h' : '1d';
        const htfCandles = await this.exchange.fetchCandles(symbol, htf, 120);
        if (htfCandles.length >= 50) {
          const ema50 = TechnicalIndicators.getEMA(htfCandles, 50);
          const lastClose = htfCandles[htfCandles.length - 1].close;
          const lastEma = ema50[ema50.length - 1];
          const bias: MtfContext['bias'] =
            lastClose > lastEma * 1.002 ? 'BULLISH' : lastClose < lastEma * 0.998 ? 'BEARISH' : 'NEUTRAL';
          mtf = { higherTimeframe: htf, bias };
        }
      } catch {
        mtf = null;
      }
    }

    if (candles.length >= 48) {
      const decision: CouncilDecision = await this.council.evaluateAsync(
        candles,
        symbol,
        mtf,
        newsSnapshot,
        false,
        undefined,
        3000
      );

      const lastCandle = candles[candles.length - 1];
      const currentPrice = lastCandle?.close ?? null;
      const atrSeries = TechnicalIndicators.getATR(candles, 14);
      const latestAtr = atrSeries[atrSeries.length - 1] || (currentPrice ? currentPrice * 0.01 : 0);
      const atrPct = currentPrice && currentPrice > 0 ? (latestAtr / currentPrice) * 100 : 1.0;

      // Blend agent consensus direction with combined international/local news impulse
      const agentDirectional =
        decision.action === 'BUY' ? decision.consensusScore
          : decision.action === 'SELL' ? -decision.consensusScore
            : 0;
      const blendedScore = Math.round(agentDirectional * 0.72 + combinedNewsScore * 0.28);

      const direction: AssetPrediction['direction'] =
        blendedScore >= 18 ? 'BULLISH'
          : blendedScore <= -18 ? 'BEARISH'
            : decision.action === 'BUY' ? 'BULLISH'
              : decision.action === 'SELL' ? 'BEARISH'
                : 'NEUTRAL';

      const action: SignalType =
        decision.action !== 'HOLD' ? decision.action
          : blendedScore >= 32 ? 'BUY'
            : blendedScore <= -32 ? 'SELL'
              : 'HOLD';

      const confidence = Math.max(
        15,
        Math.min(
          96,
          Math.round(
            decision.consensusScore * 0.68 +
            Math.min(100, Math.abs(combinedNewsScore) * 1.1) * 0.32
          )
        )
      );

      const expectedMoveMult = 0.6 + (confidence / 100) * 1.4;
      const signedMovePct = Number(
        ((direction === 'BEARISH' ? -1 : direction === 'BULLISH' ? 1 : 0) * atrPct * expectedMoveMult).toFixed(2)
      );

      const targetPrice = decision.signal.takeProfit
        ?? (currentPrice && direction !== 'NEUTRAL'
          ? Number((currentPrice * (1 + signedMovePct / 100)).toFixed(currentPrice > 100 ? 2 : 4))
          : null);
      const stopLoss = decision.signal.stopLoss
        ?? (currentPrice && direction !== 'NEUTRAL'
          ? Number((currentPrice * (1 - (signedMovePct / 200))).toFixed(currentPrice > 100 ? 2 : 4))
          : null);

      const topReasons = [
        ...decision.votes
          .filter(v => v.vote === action || (action === 'HOLD' && v.confidence >= 60))
          .slice(0, 3)
          .map(v => `${v.agent}: ${v.reason}`),
        ...(internationalNews.topDrivers.slice(0, 1).map(d => `Intl News: ${d}`)),
        ...(localNews.topDrivers.slice(0, 1).map(d => `Local News: ${d}`))
      ].slice(0, 5);

      return {
        symbol,
        bucket,
        market,
        timeframe,
        mode: 'FULL_MULTI_AGENT',
        direction,
        action,
        confidence,
        currentPrice,
        kalmanFairPrice: Number(decision.kalmanFairPrice.toFixed(currentPrice && currentPrice > 100 ? 2 : 4)),
        targetPrice,
        stopLoss,
        expectedMovePct: signedMovePct,
        internationalNews,
        localNews,
        combinedNewsScore,
        agentConsensus: {
          score: decision.consensusScore,
          verdict: decision.verdict,
          regime: decision.regime.detailedRegime,
          supportingAgents: decision.supportingAgents,
          opposingAgents: decision.opposingAgents,
          vetoReasons: decision.vetoReasons,
          topReasons
        },
        summary: `${symbol}: ${direction} (${confidence}% conf) · Agents ${decision.action} (${decision.consensusScore}%) · Intl ${internationalNews.bias} (${internationalNews.score}) / Local ${localNews.bias} (${localNews.score})`,
        generatedAt: now
      };
    }

    // Graceful News-Only fallback if OHLCV candles are unavailable
    const direction: AssetPrediction['direction'] =
      combinedNewsScore >= 15 ? 'BULLISH' : combinedNewsScore <= -15 ? 'BEARISH' : 'NEUTRAL';
    const action: SignalType =
      combinedNewsScore >= 30 ? 'BUY' : combinedNewsScore <= -30 ? 'SELL' : 'HOLD';
    const confidence = Math.max(20, Math.min(82, Math.round(35 + Math.abs(combinedNewsScore) * 0.55)));
    const expectedMovePct = Number(((direction === 'BULLISH' ? 1 : direction === 'BEARISH' ? -1 : 0) * (0.4 + Math.abs(combinedNewsScore) / 80)).toFixed(2));

    return {
      symbol,
      bucket,
      market,
      timeframe,
      mode: 'NEWS_ONLY',
      direction,
      action,
      confidence,
      currentPrice: null,
      kalmanFairPrice: null,
      targetPrice: null,
      stopLoss: null,
      expectedMovePct,
      internationalNews,
      localNews,
      combinedNewsScore,
      agentConsensus: {
        score: confidence,
        verdict: 'RISKY',
        regime: newsSnapshot.overallRegime,
        supportingAgents: ['Financial News Intelligence', 'Macroeconomic Intelligence'],
        opposingAgents: [],
        vetoReasons: ['Live OHLCV feed unavailable — News & Macro prediction only'],
        topReasons: [
          ...internationalNews.topDrivers.slice(0, 2).map(d => `Intl News: ${d}`),
          ...localNews.topDrivers.slice(0, 2).map(d => `Local News: ${d}`)
        ]
      },
      summary: `${symbol}: ${direction} (${confidence}% news-only) · Intl ${internationalNews.bias} (${internationalNews.score}) / Local ${localNews.bias} (${localNews.score})`,
      generatedAt: now
    };
  }

  async predictBatch(
    symbols: string[] = DEFAULT_PREDICTION_ASSETS,
    timeframe = '1h',
    options?: { refreshNews?: boolean }
  ): Promise<MarketPredictionReport> {
    const cleanSymbols = [...new Set(symbols.map(s => s.trim()).filter(Boolean))];
    const newsSnapshot = await this.newsEngine.getMacroSnapshot(Boolean(options?.refreshNews));

    const predictions = await Promise.all(
      cleanSymbols.map(sym => this.predictAsset(sym, timeframe, { newsSnapshot }))
    );

    predictions.sort((a, b) => b.confidence - a.confidence);

    return {
      generatedAt: Date.now(),
      timeframe,
      macroRegime: newsSnapshot.overallRegime,
      regimeSummary: newsSnapshot.regimeSummary,
      internationalSummary: computeOverallScopeSummary('INTERNATIONAL', newsSnapshot),
      localSummary: computeOverallScopeSummary('LOCAL', newsSnapshot),
      predictions,
      topBullish: predictions.filter(p => p.direction === 'BULLISH').map(p => p.symbol),
      topBearish: predictions.filter(p => p.direction === 'BEARISH').map(p => p.symbol)
    };
  }
}
