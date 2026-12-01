import { MultiAgentTradingCouncil, CouncilDecision } from '../agents/tradingCouncil';
import { ExchangeConnector } from '../connectors/exchange';
import { computeRoundTripCostFrac, resolveSymbolCostRates } from '../engine/costModel';
import { ConfluenceEntryEngine, MtfContext } from '../engine/confluenceEngine';
import { DEFAULT_WATCHLIST, PaperTrader } from '../engine/paperTrader';
import { runStrategyArena } from '../engine/strategyArena';
import { PerformanceAnalyticsEngine } from '../analytics/performanceEngine';
import { TechnicalIndicators } from '../indicators';
import { buildQuantIntelligence, QuantIntelligencePayload } from '../intelligence/quantIntelligence';
import { EconomicNewsEngine, MacroNewsSnapshot } from '../news';
import { Candle, StrategySettings, TradeRecord } from '../types';
import { normalizeSymbolPair, parseTradingViewInput } from '../utils/tradingviewParser';
import { AiConfigStore } from './aiConfig';
import { DetectedPattern, PatternAnalyzer, PatternScanReport } from './patternAnalyzer';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatAgentRequest {
  message: string;
  symbol?: string;
  timeframe?: string;
  history?: ChatTurn[];
}

export interface ChatToolTrace {
  tool: string;
  status: 'OK' | 'SKIPPED';
  detail: string;
}

export interface ChatQuickMetrics {
  symbol: string;
  timeframe: string;
  price: number;
  action: string;
  verdict: string;
  consensusScore: number;
  regime: string;
  rsi: number;
  adx: number;
  rvol: number;
  vwap: number;
  kalmanZScore: number;
  suggestedEntry?: number;
  suggestedStopLoss?: number;
  suggestedTakeProfit?: number;
  patternCount: number;
  topPatterns: Array<{ name: string; bias: string; confidence: number; status: string }>;
  mtfMatrix: Array<{ timeframe: string; bias: string; rsi: number; adx: number }>;
  councilVotes: Array<{ agent: string; vote: string; confidence: number; reason: string }>;
  watchlistTopPicks?: Array<{ symbol: string; action: string; score: number; verdict: string; price: number; topPattern: string }>;
}

export interface ChatAgentResponse {
  reply: string;
  mode: 'QUANT_AGENT' | 'HYBRID_LLM_AGENT';
  providerLabel?: string;
  thinkingSteps: string[];
  symbol: string;
  timeframe: string;
  toolsUsed: ChatToolTrace[];
  quickMetrics: ChatQuickMetrics;
  followUps: string[];
  generatedAt: number;
}

export interface CandlePriceActionSummary {
  barsAnalyzed: number;
  netChangePct: number;
  highPrice: number;
  lowPrice: number;
  rangePct: number;
  bullBars: number;
  bearBars: number;
  streakType: 'GREEN' | 'RED' | 'MIXED';
  streakCount: number;
  biggestBarPct: number;
  biggestBarType: 'BULL' | 'BEAR';
  upperWickRejections: number;
  lowerWickRejections: number;
  momentumState: 'ACCELERATING_UP' | 'ACCELERATING_DOWN' | 'STALLING' | 'CONSOLIDATING';
  narrative: string;
}

const SYMBOL_ALIASES: Array<{ regex: RegExp; fuzzy?: string[]; symbol: string }> = [
  { regex: /\b(xau\/?usd|xauusd|xau|gold)\b/i, fuzzy: ['gold', 'xauusd'], symbol: 'XAU/USD' },
  { regex: /\b(btc\/?usdt|btcusdt|bitcoin|btc)\b/i, fuzzy: ['bitcoin', 'btcusdt'], symbol: 'BTC/USDT' },
  { regex: /\b(eth\/?usdt|ethusdt|ethereum|eth)\b/i, fuzzy: ['ethereum', 'ethusdt'], symbol: 'ETH/USDT' },
  { regex: /\b(sol\/?usdt|solusdt|solana|sol)\b/i, fuzzy: ['solana', 'solusdt'], symbol: 'SOL/USDT' },
  { regex: /\b(bnb\/?usdt|bnbusdt|binance\s*coin|bnb)\b/i, fuzzy: ['bnbusdt'], symbol: 'BNB/USDT' },
  { regex: /\b(xrp\/?usdt|xrpusdt|ripple|xrp)\b/i, fuzzy: ['ripple', 'xrpusdt'], symbol: 'XRP/USDT' },
  { regex: /\b(bank\s*nifty|banknifty|nsebank)\b/i, fuzzy: ['banknifty', 'bnknifty'], symbol: 'BANKNIFTY' },
  { regex: /\b(fin\s*nifty|finnifty)\b/i, fuzzy: ['finnifty'], symbol: 'FINNIFTY' },
  { regex: /\b(midcp\s*nifty|midcpnifty|midcap\s*nifty)\b/i, fuzzy: ['midcpnifty'], symbol: 'MIDCPNIFTY' },
  { regex: /\b(nifty\s*50|nifty50|nifty)\b/i, fuzzy: ['nifty', 'nifty50'], symbol: 'NIFTY50' },
  { regex: /\b(sensex|bsesn)\b/i, fuzzy: ['sensex'], symbol: 'SENSEX' },
  { regex: /\b(india\s*vix|indiavix|vix)\b/i, fuzzy: ['indiavix'], symbol: 'INDIAVIX' }
];

const PATTERN_KNOWLEDGE: Array<{
  key: string;
  terms: string[];
  matchPatternName: RegExp;
  title: string;
  guide: string;
}> = [
  {
    key: 'sweep',
    terms: ['liquidity', 'sweep', 'sweeps', 'ssl', 'bsl', 'stophunt', 'fakeout'],
    matchPatternName: /sweep/i,
    title: 'Liquidity Sweep (SSL / BSL)',
    guide: 'Institutions push price briefly beyond a prior swing low (SSL) or swing high (BSL) to trigger stop-losses and absorb liquidity, then snap back inside the range.'
  },
  {
    key: 'fvg',
    terms: ['fvg', 'imbalance', 'gap'],
    matchPatternName: /fvg/i,
    title: 'Fair Value Gap (FVG)',
    guide: 'A 3-candle price imbalance where candle[i-2] and candle[i] do not overlap. Price frequently retraces into unmitigated FVGs before resuming the impulse.'
  },
  {
    key: 'ob',
    terms: ['orderblock', 'supply', 'demand'],
    matchPatternName: /order block/i,
    title: 'Institutional Order Block (OB)',
    guide: 'The final opposite-colored candle immediately before a strong displacement candle that breaks structure. Unmitigated OBs act as institutional reaction zones.'
  },
  {
    key: 'structure',
    terms: ['bos', 'choch', 'structure', 'breakout', 'trendline'],
    matchPatternName: /bos|choch|swing structure/i,
    title: 'BOS & CHoCH (Market Structure)',
    guide: 'Break of Structure (BOS) confirms trend continuation beyond a swing point; Change of Character (CHoCH) is the first structural break against the prior trend.'
  },
  {
    key: 'double',
    terms: ['double', 'top', 'bottom', 'neckline'],
    matchPatternName: /double top|double bottom/i,
    title: 'Double Top / Double Bottom',
    guide: 'Twin swing highs (M-top) or lows (W-bottom) testing the same level with waning momentum; confirmed when a candle closes decisively through the neckline.'
  },
  {
    key: 'hs',
    terms: ['head', 'shoulders', 'inverse'],
    matchPatternName: /head & shoulders/i,
    title: 'Head & Shoulders / Inverse H&S',
    guide: 'Three-swing reversal with a deeper central peak/trough flanked by two shoulders; breaking the neckline projects a measured move.'
  },
  {
    key: 'triangle',
    terms: ['triangle', 'wedge', 'coil', 'squeeze', 'ascending', 'descending', 'symmetrical', 'compression'],
    matchPatternName: /triangle|squeeze|inside bar/i,
    title: 'Triangles & Volatility Squeeze',
    guide: 'Converging swings and Bollinger bandwidth compression build breakout energy; confirm direction with RVOL expansion (> 1.15x).'
  },
  {
    key: 'divergence',
    terms: ['divergence', 'div'],
    matchPatternName: /divergence/i,
    title: 'RSI Divergence',
    guide: 'Price prints a new extreme while RSI prints a weaker extreme, signaling momentum exhaustion ahead of a reversal.'
  },
  {
    key: 'candle',
    terms: ['engulfing', 'pinbar', 'hammer', 'shooting', 'doji', 'morning', 'evening', 'candlestick', 'candle', 'wick'],
    matchPatternName: /engulfing|pinbar|doji|morning star|evening star|inside bar/i,
    title: 'Candlestick Price-Action Triggers',
    guide: 'Engulfing bars, Pinbars/Hammers, Inside Bars, and Morning/Evening Stars provide bar-level confirmation at key VWAP, FVG, OB, or SSL/BSL levels.'
  }
];

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 3;
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[b.length];
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9/.:%$\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function hasFuzzyTerm(tokens: string[], targets: string[], maxDist = 1): boolean {
  for (const tok of tokens) {
    const clean = tok.replace(/[^a-z0-9]/g, '');
    if (clean.length < 2) continue;
    for (const tgt of targets) {
      if (clean === tgt) return true;
      if (tgt.length >= 5 && clean.length >= 5) {
        const limit = tgt.length >= 7 ? Math.min(2, maxDist + 1) : maxDist;
        if (levenshtein(clean, tgt) <= limit) return true;
      }
    }
  }
  return false;
}

function extractSymbolsFromText(text: string, fallbackSymbol: string, history: ChatTurn[] = []): string[] {
  const found: string[] = [];

  const urlMatch = text.match(/https?:\/\/[^\s]+/i);
  if (urlMatch) {
    try {
      const parsed = parseTradingViewInput(urlMatch[0]);
      if (parsed.symbol) found.push(parsed.symbol);
    } catch {}
  }
  const tvMatch = text.match(/\b(?:NSE|BSE|OANDA|BINANCE):[A-Z0-9._-]+\b/i);
  if (tvMatch) found.push(normalizeSymbolPair(tvMatch[0]));

  const pairMatch = text.match(/\b[A-Z]{2,6}\/[A-Z]{2,6}\b/g);
  if (pairMatch) {
    for (const p of pairMatch) found.push(normalizeSymbolPair(p));
  }

  const tokens = tokenize(text);
  for (const a of SYMBOL_ALIASES) {
    if (a.regex.test(text) || (a.fuzzy && hasFuzzyTerm(tokens, a.fuzzy, 1))) {
      if (!found.includes(a.symbol)) found.push(a.symbol);
    }
  }

  if (found.length === 0 && history.length > 0) {
    for (let i = history.length - 1; i >= Math.max(0, history.length - 4); i--) {
      const prevTxt = history[i].content || '';
      for (const a of SYMBOL_ALIASES) {
        if (a.regex.test(prevTxt) && !found.includes(a.symbol)) {
          found.push(a.symbol);
          break;
        }
      }
      if (found.length > 0) break;
    }
  }

  if (found.length === 0) found.push(normalizeSymbolPair(fallbackSymbol || 'XAU/USD'));
  return [...new Set(found)].slice(0, 3);
}

function extractTimeframe(text: string, fallbackTf: string): string {
  const m = text.match(/\b(1m|3m|5m|15m|30m|1h|4h|1d)\b/i);
  return m ? m[1].toLowerCase() : (fallbackTf || '15m');
}

function formatPrice(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) < 5) return n.toFixed(4);
  return n.toFixed(2);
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

function analyzeCandlePriceAction(candles: Candle[], lookback = 8): CandlePriceActionSummary {
  const slice = candles.slice(-Math.min(candles.length, Math.max(3, lookback)));
  if (slice.length < 2) {
    return {
      barsAnalyzed: slice.length,
      netChangePct: 0,
      highPrice: slice[0]?.high ?? 0,
      lowPrice: slice[0]?.low ?? 0,
      rangePct: 0,
      bullBars: 0,
      bearBars: 0,
      streakType: 'MIXED',
      streakCount: 0,
      biggestBarPct: 0,
      biggestBarType: 'BULL',
      upperWickRejections: 0,
      lowerWickRejections: 0,
      momentumState: 'CONSOLIDATING',
      narrative: 'Insufficient recent candles to describe short-term candle flow.'
    };
  }

  const first = slice[0];
  const last = slice[slice.length - 1];
  const netChangePct = first.open > 0 ? ((last.close - first.open) / first.open) * 100 : 0;
  const highPrice = Math.max(...slice.map(c => c.high));
  const lowPrice = Math.min(...slice.map(c => c.low));
  const rangePct = lowPrice > 0 ? ((highPrice - lowPrice) / lowPrice) * 100 : 0;

  let bullBars = 0;
  let bearBars = 0;
  let upperWickRejections = 0;
  let lowerWickRejections = 0;
  let biggestBarPct = 0;
  let biggestBarType: 'BULL' | 'BEAR' = 'BULL';

  for (const c of slice) {
    if (c.close >= c.open) bullBars++;
    else bearBars++;

    const r = Math.max(1e-8, c.high - c.low);
    const upperW = (c.high - Math.max(c.open, c.close)) / r;
    const lowerW = (Math.min(c.open, c.close) - c.low) / r;
    if (upperW >= 0.42) upperWickRejections++;
    if (lowerW >= 0.42) lowerWickRejections++;

    const movePct = c.open > 0 ? ((c.close - c.open) / c.open) * 100 : 0;
    if (Math.abs(movePct) > Math.abs(biggestBarPct)) {
      biggestBarPct = movePct;
      biggestBarType = movePct >= 0 ? 'BULL' : 'BEAR';
    }
  }

  // Trailing streak
  const lastBull = last.close >= last.open;
  let streakCount = 0;
  for (let i = slice.length - 1; i >= 0; i--) {
    if ((slice[i].close >= slice[i].open) === lastBull) streakCount++;
    else break;
  }
  const streakType: CandlePriceActionSummary['streakType'] =
    streakCount >= 2 ? (lastBull ? 'GREEN' : 'RED') : 'MIXED';

  const half = Math.floor(slice.length / 2);
  const firstHalfMove = slice[half].close - slice[0].open;
  const secondHalfMove = last.close - slice[half].open;
  let momentumState: CandlePriceActionSummary['momentumState'] = 'CONSOLIDATING';
  if (secondHalfMove > 0 && secondHalfMove > Math.abs(firstHalfMove) * 0.8 && netChangePct > 0.08) {
    momentumState = 'ACCELERATING_UP';
  } else if (secondHalfMove < 0 && Math.abs(secondHalfMove) > Math.abs(firstHalfMove) * 0.8 && netChangePct < -0.08) {
    momentumState = 'ACCELERATING_DOWN';
  } else if (Math.abs(netChangePct) > 0.15 && Math.abs(secondHalfMove) < Math.abs(firstHalfMove) * 0.4) {
    momentumState = 'STALLING';
  }

  const dirWord = netChangePct > 0.05 ? 'climbed' : netChangePct < -0.05 ? 'pulled back' : 'moved sideways';
  const wickNote =
    lowerWickRejections > upperWickRejections && lowerWickRejections >= 2
      ? `Buyers absorbed dips with ${lowerWickRejections} lower-wick rejections near ${formatPrice(lowPrice)}.`
      : upperWickRejections > lowerWickRejections && upperWickRejections >= 2
        ? `Sellers defended highs with ${upperWickRejections} upper-wick rejections near ${formatPrice(highPrice)}.`
        : 'Wicks are balanced with no extreme single-side absorption.';

  const narrative = `Over the last ${slice.length} bars, price ${dirWord} ${netChangePct >= 0 ? '+' : ''}${netChangePct.toFixed(2)}% inside a ${rangePct.toFixed(2)}% range (${formatPrice(lowPrice)}–${formatPrice(highPrice)}), printing ${bullBars} green vs ${bearBars} red candles (${streakCount >= 2 ? `${streakCount} consecutive ${streakType.toLowerCase()} bars` : 'alternating flow'}). Strongest bar was ${biggestBarPct >= 0 ? '+' : ''}${biggestBarPct.toFixed(2)}%. ${wickNote}`;

  return {
    barsAnalyzed: slice.length,
    netChangePct: Number(netChangePct.toFixed(2)),
    highPrice,
    lowPrice,
    rangePct: Number(rangePct.toFixed(2)),
    bullBars,
    bearBars,
    streakType,
    streakCount,
    biggestBarPct: Number(biggestBarPct.toFixed(2)),
    biggestBarType,
    upperWickRejections,
    lowerWickRejections,
    momentumState,
    narrative
  };
}

interface ParsedClauses {
  tokens: string[];
  symbols: string[];
  timeframe: string;
  isGreeting: boolean;
  isSimpleMode: boolean;
  askedCompare: boolean;
  askedScan: boolean;
  askedDecision: boolean;
  askedBuy: boolean;
  askedSell: boolean;
  askedPriceAction: boolean; // "what happened", "last candles", "why drop/pump", "momentum"
  askedScalpVsSwing: boolean; // "scalping or swing", "which timeframe"
  askedRiskMath: boolean; // "what if i risk 2%", "how much qty/profit", "capital"
  customRiskPct: number | null;
  customCapitalUsd: number | null;
  priceMentions: number[];
  askedLevels: boolean;
  askedTrap: boolean;
  askedPatterns: boolean;
  matchedPatternGuides: typeof PATTERN_KNOWLEDGE;
  indicatorTerms: string[];
  askedWhy: boolean;
  askedMtf: boolean;
  askedNews: boolean;
  askedPortfolio: boolean;
  askedPastTradeWhy: boolean;
  askedArena: boolean;
  askedConceptExplain: boolean;
  askedFullOverview: boolean;
}

function parseUserClauses(
  message: string,
  fallbackSymbol: string,
  fallbackTf: string,
  history: ChatTurn[]
): ParsedClauses {
  const lower = message.toLowerCase().trim();
  const tokens = tokenize(message);
  const symbols = extractSymbolsFromText(message, fallbackSymbol, history);
  const timeframe = extractTimeframe(message, fallbackTf);

  // Extract risk% like "risk 2%" or "2% risk"
  const riskPctMatch = lower.match(/(?:risk\s*(?:of)?\s*|with\s*)(\d+(?:\.\d+)?)\s*%|(\d+(?:\.\d+)?)\s*%\s*risk/i);
  const customRiskPct = riskPctMatch ? Number(riskPctMatch[1] || riskPctMatch[2]) : null;

  // Extract capital like "$5000" or "5000 dollars" or "capital 2000"
  const capMatch = lower.match(/\$\s*(\d+(?:\.\d+)?)|(?:capital|account|balance|with)\s*\$?\s*(\d+(?:\.\d+)?)/i);
  const customCapitalUsd = capMatch ? Number(capMatch[1] || capMatch[2]) : null;

  // Remaining numbers as price mentions (excluding timeframe/EMA/risk%/capital numbers)
  const stripped = lower
    .replace(/\b(1m|3m|5m|15m|30m|1h|4h|1d|nifty\s*50|nifty50|ema\s*\d+|sma\s*\d+)\b/gi, ' ')
    .replace(/\d+(?:\.\d+)?\s*%/g, ' ')
    .replace(/\$\s*\d+(?:\.\d+)?/g, ' ');
  const priceMentions = (stripped.match(/\b\d+(?:\.\d+)?\b/g) || [])
    .map(Number)
    .filter(n => Number.isFinite(n) && n > 0 && n !== customCapitalUsd);

  const askedBuy = hasFuzzyTerm(tokens, ['buy', 'long', 'bullish', 'bull', 'up', 'pump', 'rally', 'call'], 1);
  const askedSell = hasFuzzyTerm(tokens, ['sell', 'short', 'bearish', 'bear', 'down', 'dump', 'crash', 'drop', 'put'], 1);
  const askedTradeIdea = /\b(give\s+(?:me\s+)?(?:a\s+)?trade|find\s+(?:a\s+)?trade|trade\s+idea|suggest\s+(?:a\s+)?trade|new\s+trade|take\s+a\s+trade)\b/i.test(lower);
  const askedOutlook = /\b(where\s+will|next\s+move|what\s+do\s+you\s+think|going\s+next|outlook|expect|target\s+next)\b/i.test(lower);
  const askedMarketPulse =
    /\b(how\s+is\s+(?:the\s+)?market|market\s+(?:today|looking|condition|pulse|mood))\b/i.test(lower) &&
    !/\b(gold|xau|btc|eth|sol|bnb|xrp|nifty|banknifty|sensex|finnifty)\b/i.test(lower);

  const askedDecision =
    askedBuy ||
    askedSell ||
    askedTradeIdea ||
    askedOutlook ||
    hasFuzzyTerm(tokens, ['should', 'enter', 'entry', 'direction', 'bias', 'forecast', 'predict', 'signal', 'setup', 'good'], 1);

  const askedCompare = symbols.length >= 2 || hasFuzzyTerm(tokens, ['compare', 'versus', 'vs', 'better'], 1);
  const askedScan =
    askedTradeIdea ||
    askedMarketPulse ||
    hasFuzzyTerm(tokens, ['scan', 'scanner', 'screener', 'watchlist', 'opportunities', 'opportunity'], 1) ||
    /\b(best\s+(?:trade|setup|coin|stock|index|asset|pick)|top\s+picks|what\s+to\s+trade|where\s+to\s+trade|which\s+market|all\s+markets)\b/i.test(lower);

  const askedTrap = hasFuzzyTerm(tokens, ['trap', 'fakeout', 'fake', 'bulltrap', 'beartrap', 'manipulation', 'stopout'], 1);

  const askedPriceAction =
    askedOutlook ||
    /\bexplain\s+(?:this\s+)?chart\b/i.test(lower) ||
    hasFuzzyTerm(tokens, ['happened', 'happening', 'candles', 'candle', 'recent', 'last', 'momentum', 'pumping', 'dumping', 'dropping', 'falling', 'rising', 'moving', 'action', 'today'], 1) ||
    /\b(why\s+did|what\s+is\s+happening|last\s+\d+)\b/i.test(lower);

  const askedScalpVsSwing =
    hasFuzzyTerm(tokens, ['scalp', 'scalping', 'swing', 'intraday', 'timeframe', 'timeframes', 'suitable'], 1) ||
    /\b(which\s+timeframe|best\s+timeframe|3m\s+or\s+15m|15m\s+or\s+1h)\b/i.test(lower);

  const askedRiskMath =
    customRiskPct !== null ||
    customCapitalUsd !== null ||
    hasFuzzyTerm(tokens, ['sizing', 'quantity', 'qty', 'lot', 'lots', 'profit', 'payout', 'calculate', 'risk'], 1);

  const askedLevels =
    askedOutlook ||
    priceMentions.length > 0 ||
    hasFuzzyTerm(tokens, ['support', 'resistance', 'level', 'levels', 'target', 'targets', 'stop', 'sl', 'tp', 'break', 'breaks', 'above', 'below', 'reach', 'hit'], 1);

  const matchedPatternGuides = PATTERN_KNOWLEDGE.filter(
    g => hasFuzzyTerm(tokens, g.terms, 1) || g.terms.some(t => lower.includes(t))
  );
  const askedPatterns =
    matchedPatternGuides.length > 0 ||
    /\bexplain\s+(?:this\s+)?chart\b/i.test(lower) ||
    hasFuzzyTerm(tokens, ['pattern', 'patterns', 'chart', 'candlestick', 'formation', 'priceaction'], 2);

  const indicatorTerms: string[] = [];
  if (hasFuzzyTerm(tokens, ['rsi', 'overbought', 'oversold'], 1)) indicatorTerms.push('RSI');
  if (hasFuzzyTerm(tokens, ['adx', 'chop', 'trending'], 1)) indicatorTerms.push('ADX');
  if (hasFuzzyTerm(tokens, ['vwap'], 1)) indicatorTerms.push('VWAP');
  if (hasFuzzyTerm(tokens, ['ema', 'moving', 'crossover'], 1)) indicatorTerms.push('EMA');
  if (hasFuzzyTerm(tokens, ['volume', 'rvol'], 1)) indicatorTerms.push('RVOL');
  if (hasFuzzyTerm(tokens, ['kalman', 'fair'], 1)) indicatorTerms.push('KALMAN');
  if (hasFuzzyTerm(tokens, ['bollinger', 'bands'], 1)) indicatorTerms.push('BB');

  const askedWhy =
    hasFuzzyTerm(tokens, ['why', 'reason', 'hold', 'holding', 'blocked', 'veto', 'vetoed', 'reject', 'rejected'], 1) ||
    /\b(no\s+trade|not\s+trading|why\s+wait)\b/i.test(lower);

  const askedMtf =
    hasFuzzyTerm(tokens, ['mtf', 'higher', 'htf', '15m', '1h', '4h', '1d'], 1) ||
    /\bmulti[- ]?timeframe\b/i.test(lower);

  const askedNews = askedMarketPulse || hasFuzzyTerm(tokens, ['news', 'macro', 'fed', 'rbi', 'inflation', 'cpi', 'tariff', 'war', 'geopolitical', 'headline', 'sentiment'], 1);
  const askedPortfolio =
    hasFuzzyTerm(tokens, ['portfolio', 'position', 'positions', 'pnl', 'wallet', 'balance', 'equity', 'history', 'winrate'], 1) ||
    /\b(my\s+trades?|open\s+trades?|closed\s+trades?|trade\s+history)\b/i.test(lower);
  const askedPastTradeWhy =
    hasFuzzyTerm(tokens, ['lost', 'loss', 'losing', 'missed', 'closed', 'mistake', 'mistakes'], 1) ||
    /\b(last\s+trade|past\s+trade|why\s+did\s+(?:i|my|it)\s+lose)\b/i.test(lower);
  const askedArena = hasFuzzyTerm(tokens, ['strategy', 'strategies', 'backtest', 'sharpe', 'arena', 'model', 'models'], 1);
  const askedConceptExplain =
    /\b(what\s+is|how\s+does|how\s+do|explain|teach|meaning|simple\s+words|beginner|in\s+simple)\b/i.test(lower);
  const isSimpleMode = /\b(simple|plain|short|brief|quick|tldr|easy)\b/i.test(lower);
  const askedFullOverview = hasFuzzyTerm(tokens, ['analyze', 'analysis', 'report', 'overview', 'everything', 'full', 'summary'], 2);

  const isGreeting =
    tokens.length <= 5 &&
    hasFuzzyTerm(tokens, ['hi', 'hello', 'hey', 'hii', 'yo', 'sup', 'help', 'capabilities'], 1) &&
    !askedDecision &&
    !askedPatterns &&
    !askedScan &&
    !askedCompare &&
    !askedPortfolio;

  return {
    tokens,
    symbols,
    timeframe,
    isGreeting,
    isSimpleMode,
    askedCompare,
    askedScan,
    askedDecision,
    askedBuy,
    askedSell,
    askedPriceAction,
    askedScalpVsSwing,
    askedRiskMath,
    customRiskPct,
    customCapitalUsd,
    priceMentions,
    askedLevels,
    askedTrap,
    askedPatterns,
    matchedPatternGuides,
    indicatorTerms,
    askedWhy,
    askedMtf,
    askedNews,
    askedPortfolio,
    askedPastTradeWhy,
    askedArena,
    askedConceptExplain,
    askedFullOverview
  };
}

export class QuantChatAgent {
  constructor(
    private exchange: ExchangeConnector,
    private paperTrader: PaperTrader,
    private newsEngine: EconomicNewsEngine,
    private aiConfigStore: AiConfigStore = new AiConfigStore()
  ) {}

  private async fetchMtfMatrix(symbol: string): Promise<Array<{ timeframe: string; bias: string; rsi: number; adx: number }>> {
    const tfs = ['15m', '1h', '4h', '1d'];
    return Promise.all(
      tfs.map(async tf => {
        try {
          const candles = await this.exchange.fetchCandles(symbol, tf, 120);
          if (candles.length < 30) return { timeframe: tf, bias: 'NEUTRAL', rsi: 50, adx: 20 };
          const closed = candles.slice(0, -1);
          const ema9 = TechnicalIndicators.getEMA(closed, 9);
          const ema21 = TechnicalIndicators.getEMA(closed, 21);
          const rsiList = TechnicalIndicators.getRSI(closed, 14);
          const adxList = TechnicalIndicators.getADX(closed, 14);
          const vwap = TechnicalIndicators.getSessionVWAP(closed);
          const last = closed[closed.length - 1];
          const f = ema9[ema9.length - 1] ?? last.close;
          const s = ema21[ema21.length - 1] ?? last.close;
          const v = vwap[vwap.length - 1]?.vwap ?? last.close;
          let bias = 'NEUTRAL';
          if (f > s && last.close >= v) bias = 'BULLISH';
          else if (f < s && last.close < v) bias = 'BEARISH';
          return {
            timeframe: tf,
            bias,
            rsi: Number((rsiList[rsiList.length - 1] ?? 50).toFixed(1)),
            adx: Number((adxList[adxList.length - 1]?.adx ?? 20).toFixed(1))
          };
        } catch {
          return { timeframe: tf, bias: 'NEUTRAL', rsi: 50, adx: 20 };
        }
      })
    );
  }

  private async analyzeSingleAsset(
    symbol: string,
    timeframe: string,
    settings: StrategySettings,
    macroSnap: MacroNewsSnapshot | null
  ): Promise<{
    symbol: string;
    candles: Candle[];
    price: number;
    priceAction: CandlePriceActionSummary;
    council: CouncilDecision;
    patterns: PatternScanReport;
    quant: QuantIntelligencePayload;
    mtfMatrix: Array<{ timeframe: string; bias: string; rsi: number; adx: number }>;
  }> {
    const [candles, livePrice, mtfMatrix] = await Promise.all([
      this.exchange.fetchCandles(symbol, timeframe, 260),
      this.exchange.fetchFastPrice(symbol).catch(() => null),
      this.fetchMtfMatrix(symbol)
    ]);

    const htf = getHigherTf(timeframe);
    const htfRow = mtfMatrix.find(m => m.timeframe === htf);
    const mtfCtx: MtfContext | null = htfRow
      ? { higherTimeframe: htf, bias: htfRow.bias as MtfContext['bias'] }
      : null;

    const council = new MultiAgentTradingCouncil(settings).evaluate(candles, symbol, mtfCtx, macroSnap, false);
    const patterns = PatternAnalyzer.analyze(candles, symbol, timeframe);
    const priceAction = analyzeCandlePriceAction(candles, 8);
    const riskSnap = this.paperTrader.getRiskSnapshot();
    const riskCfg = this.paperTrader.getRiskConfig();
    const quant = buildQuantIntelligence({
      symbol,
      timeframe,
      candles,
      council,
      riskSnapshot: {
        emergencyShutdown: riskSnap.emergencyShutdown,
        dailyLossLimitHit: riskSnap.dailyLossLimitHit,
        killSwitchReason: riskSnap.killSwitchReason,
        portfolioHeatPercent: riskSnap.portfolioHeatPercent,
        dailyPnlPercent: riskSnap.dailyPnlPercent,
        consecutiveLosses: riskSnap.consecutiveLosses
      },
      maxPortfolioHeatPct: riskCfg.maxPortfolioHeatPercent,
      maxDailyLossPct: riskCfg.maxDailyLossPercent,
      kalmanZScore: council.kalmanZScore,
      kalmanFairPrice: council.kalmanFairPrice
    });

    const price = livePrice ?? candles[candles.length - 1]?.close ?? patterns.currentPrice;
    return { symbol, candles, price, priceAction, council, patterns, quant, mtfMatrix };
  }

  private async evaluateTimeframeSuitability(symbol: string, settings: StrategySettings, macroSnap: MacroNewsSnapshot | null) {
    const tfs = ['3m', '15m', '1h'];
    const costFrac = computeRoundTripCostFrac(resolveSymbolCostRates(symbol, settings));
    return Promise.all(
      tfs.map(async tf => {
        try {
          const candles = await this.exchange.fetchCandles(symbol, tf, 220);
          if (candles.length < 50) return { timeframe: tf, atrPct: 0, adx: 20, action: 'HOLD', score: 0, costRatioPct: 0 };
          const council = new MultiAgentTradingCouncil(settings).evaluate(candles, symbol, null, macroSnap, false);
          const stopDistPct = council.regime.atrPercent * 2.0;
          const costRatioPct = stopDistPct > 0 ? ((costFrac * 100) / stopDistPct) * 100 : 100;
          return {
            timeframe: tf,
            atrPct: council.regime.atrPercent,
            adx: council.regime.adx,
            action: council.action,
            score: council.consensusScore,
            costRatioPct: Number(costRatioPct.toFixed(1))
          };
        } catch {
          return { timeframe: tf, atrPct: 0, adx: 20, action: 'HOLD', score: 0, costRatioPct: 0 };
        }
      })
    );
  }

  async respond(req: ChatAgentRequest): Promise<ChatAgentResponse> {
    const message = String(req.message || '').trim();
    const workerState = this.paperTrader.getState();
    const history = Array.isArray(req.history) ? req.history : [];
    const parsed = parseUserClauses(
      message,
      req.symbol || workerState.symbol || 'XAU/USD',
      req.timeframe || workerState.timeframe || '15m',
      history
    );
    const primarySymbol = parsed.symbols[0];
    const timeframe = parsed.timeframe;
    const toolsUsed: ChatToolTrace[] = [];
    const thinkingSteps: string[] = [];

    thinkingSteps.push(
      `Understood input "${message}" -> Focus: ${parsed.symbols.join(', ')} (${timeframe})${parsed.priceMentions.length ? ` · Target level(s): ${parsed.priceMentions.join(', ')}` : ''}${parsed.customRiskPct ? ` · Custom risk: ${parsed.customRiskPct}%` : ''}`
    );

    const macroSnap = await this.newsEngine.getMacroSnapshot().catch(() => null);
    toolsUsed.push({
      tool: 'EconomicNewsEngine',
      status: macroSnap ? 'OK' : 'SKIPPED',
      detail: macroSnap
        ? `Regime ${macroSnap.overallRegime} (Gold ${macroSnap.buckets.gold.score}, Crypto ${macroSnap.buckets.crypto.score}, India ${macroSnap.buckets.india.score})`
        : 'Macro feed unavailable'
    });

    const assetAnalyses = await Promise.all(
      parsed.symbols.map(sym => this.analyzeSingleAsset(sym, timeframe, workerState.settings, macroSnap))
    );
    const primary = assetAnalyses[0];

    thinkingSteps.push(
      `Analyzed live ${primary.symbol} (${timeframe}) candles @ ${formatPrice(primary.price)}: ${primary.priceAction.netChangePct >= 0 ? '+' : ''}${primary.priceAction.netChangePct}% over last ${primary.priceAction.barsAnalyzed} bars, ${primary.patterns.patterns.length} pattern(s), Council ${primary.council.action} (${primary.council.consensusScore}/100)`
    );

    toolsUsed.push({
      tool: 'Market & Pattern Engine',
      status: 'OK',
      detail: `${parsed.symbols.join(', ')} (${timeframe}) · ${primary.patterns.patterns.length} patterns · ${primary.priceAction.barsAnalyzed}-bar flow`
    });
    toolsUsed.push({
      tool: '5-Agent Quant Council',
      status: 'OK',
      detail: `${primary.symbol}: ${primary.council.action} [${primary.council.verdict} ${primary.council.consensusScore}/100] · Kalman z=${primary.council.kalmanZScore}`
    });
    toolsUsed.push({
      tool: 'MTF Matrix (15m/1h/4h/1d)',
      status: 'OK',
      detail: primary.mtfMatrix.map(m => `${m.timeframe}:${m.bias}`).join(' | ')
    });

    let tfSuitability: Awaited<ReturnType<QuantChatAgent['evaluateTimeframeSuitability']>> | undefined;
    if (parsed.askedScalpVsSwing) {
      tfSuitability = await this.evaluateTimeframeSuitability(primary.symbol, workerState.settings, macroSnap);
      thinkingSteps.push(`Evaluated 3m vs 15m vs 1h volatility & cost-to-risk for ${primary.symbol}`);
      toolsUsed.push({
        tool: 'Timeframe Suitability Scanner',
        status: 'OK',
        detail: tfSuitability.map(t => `${t.timeframe}:${t.action}(${t.score})`).join(' | ')
      });
    }

    let watchlistTopPicks: ChatQuickMetrics['watchlistTopPicks'] | undefined;
    if (parsed.askedScan) {
      const scanList = (workerState.watchlist || DEFAULT_WATCHLIST).slice(0, 10);
      const scanned = await Promise.all(
        scanList.map(async sym => {
          try {
            const c = await this.exchange.fetchCandles(sym, timeframe, 220);
            if (c.length < 48) return null;
            const council = new MultiAgentTradingCouncil(workerState.settings).evaluate(c, sym, null, macroSnap, false);
            const pat = PatternAnalyzer.analyze(c, sym, timeframe);
            return {
              symbol: sym,
              action: council.action,
              score: council.consensusScore,
              verdict: council.verdict,
              price: c[c.length - 1].close,
              topPattern: pat.patterns[0]?.name || 'Equilibrium'
            };
          } catch {
            return null;
          }
        })
      );
      const valid = scanned
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
        .sort((a, b) => {
          const aAct = a.action !== 'HOLD' ? 1 : 0;
          const bAct = b.action !== 'HOLD' ? 1 : 0;
          if (aAct !== bAct) return bAct - aAct;
          return b.score - a.score;
        });
      watchlistTopPicks = valid.slice(0, 6);
      thinkingSteps.push(`Scanned ${valid.length} watchlist markets on ${timeframe}; top pick ${valid[0]?.symbol || 'N/A'}`);
      toolsUsed.push({
        tool: 'Portfolio Watchlist Scanner',
        status: 'OK',
        detail: `Ranked ${valid.length} markets on ${timeframe}`
      });
    }

    let arenaRankings: Array<{ name: string; score: number; pnlPct: number; sharpe: number; pf: number; wr: number }> = [];
    let arenaRegime = '';
    let arenaRec = '';
    if (parsed.askedArena && primary.candles.length >= 120) {
      const arena = runStrategyArena(primary.candles, primary.symbol, timeframe, workerState.settings);
      arenaRegime = arena.regime;
      arenaRec = arena.recommendedStrategyId;
      arenaRankings = arena.rankings.slice(0, 4).map(r => ({
        name: r.strategyName,
        score: r.arenaScore,
        pnlPct: r.totalPnlPercent,
        sharpe: r.sharpeRatio,
        pf: r.profitFactor,
        wr: r.winRate
      }));
      thinkingSteps.push(`Backtested all 6 strategies on ${primary.symbol} (${timeframe}); winner ${arena.recommendedStrategyId}`);
      toolsUsed.push({
        tool: 'Strategy Arena Backtester',
        status: 'OK',
        detail: `Best: ${arena.recommendedStrategyId} (${arena.regime})`
      });
    }

    const perf = PerformanceAnalyticsEngine.analyze(workerState.trades || [], workerState.initialBalance || 10000);
    if (parsed.askedPortfolio || parsed.askedPastTradeWhy) {
      thinkingSteps.push(`Audited portfolio: equity $${workerState.equity.toFixed(2)}, ${workerState.positions.length} open, ${workerState.trades.length} closed trades`);
      toolsUsed.push({
        tool: 'PaperTrader & RiskManager Audit',
        status: 'OK',
        detail: `Equity $${workerState.equity.toFixed(2)}, ${workerState.positions.length} open, ${workerState.trades.length} closed`
      });
    }

    const ctx = {
      message,
      history,
      parsed,
      primary,
      comparisons: assetAnalyses.slice(1),
      macroSnap,
      watchlistTopPicks,
      tfSuitability,
      arenaRankings,
      arenaRegime,
      arenaRec,
      workerState,
      perf
    };

    const llmOut = await this.tryLlmWithTools(message, history, ctx, toolsUsed, thinkingSteps);
    const reply = llmOut?.text || this.composeDynamicThoughtfulReply(ctx, thinkingSteps);

    const diag = primary.council.signal.diagnostics;
    const quickMetrics: ChatQuickMetrics = {
      symbol: primary.symbol,
      timeframe,
      price: Number(formatPrice(primary.price)),
      action: primary.council.action,
      verdict: primary.council.verdict,
      consensusScore: primary.council.consensusScore,
      regime: primary.council.regime.regime,
      rsi: primary.patterns.rsi,
      adx: primary.council.regime.adx,
      rvol: primary.council.regime.rvol,
      vwap: primary.patterns.vwap,
      kalmanZScore: primary.council.kalmanZScore,
      suggestedEntry: diag?.suggestedEntry ?? primary.price,
      suggestedStopLoss: diag?.suggestedStopLoss,
      suggestedTakeProfit: diag?.suggestedTakeProfit,
      patternCount: primary.patterns.patterns.length,
      topPatterns: primary.patterns.patterns.slice(0, 6).map(p => ({
        name: p.name,
        bias: p.bias,
        confidence: p.confidence,
        status: p.status
      })),
      mtfMatrix: primary.mtfMatrix,
      councilVotes: primary.council.votes.map(v => ({
        agent: v.agent,
        vote: v.vote,
        confidence: v.confidence,
        reason: v.reason
      })),
      watchlistTopPicks
    };

    return {
      reply,
      mode: llmOut ? 'HYBRID_LLM_AGENT' : 'QUANT_AGENT',
      providerLabel: llmOut ? llmOut.providerLabel : 'Local Compositional Quant Engine',
      thinkingSteps,
      symbol: primary.symbol,
      timeframe,
      toolsUsed,
      quickMetrics,
      followUps: this.buildSmartFollowUps(parsed, primary.symbol, timeframe),
      generatedAt: Date.now()
    };
  }

  private buildSmartFollowUps(parsed: ParsedClauses, symbol: string, timeframe: string): string[] {
    const out: string[] = [];
    if (!parsed.askedPriceAction) out.push(`What happened in the last 8 candles on ${symbol} ${timeframe}?`);
    if (!parsed.askedDecision) out.push(`Should I buy or sell ${symbol} right now?`);
    if (!parsed.askedPatterns) out.push(`Check Double Bottom, FVG, and Liquidity Sweeps on ${symbol}`);
    if (!parsed.askedScalpVsSwing) out.push(`Is ${symbol} better for 3m scalping or 15m/1h swing right now?`);
    if (!parsed.askedScan) out.push(`Scan all markets on ${timeframe} for the best trade`);
    return out.slice(0, 4);
  }

  private composeDynamicThoughtfulReply(
    ctx: {
      message: string;
      history: ChatTurn[];
      parsed: ParsedClauses;
      primary: Awaited<ReturnType<QuantChatAgent['analyzeSingleAsset']>>;
      comparisons: Array<Awaited<ReturnType<QuantChatAgent['analyzeSingleAsset']>>>;
      macroSnap: MacroNewsSnapshot | null;
      watchlistTopPicks?: ChatQuickMetrics['watchlistTopPicks'];
      tfSuitability?: Awaited<ReturnType<QuantChatAgent['evaluateTimeframeSuitability']>>;
      arenaRankings: Array<{ name: string; score: number; pnlPct: number; sharpe: number; pf: number; wr: number }>;
      arenaRegime: string;
      arenaRec: string;
      workerState: ReturnType<PaperTrader['getState']>;
      perf: ReturnType<typeof PerformanceAnalyticsEngine.analyze>;
    },
    thinkingSteps: string[]
  ): string {
    const { parsed, primary, comparisons, macroSnap, watchlistTopPicks, tfSuitability, arenaRankings, workerState, perf } = ctx;
    const p = primary.patterns;
    const c = primary.council;
    const q = primary.quant;
    const pa = primary.priceAction;
    const diag = c.signal.diagnostics;

    if (parsed.isGreeting) {
      return [
        `Hey! I'm **AetherQuant Agent**, watching **${primary.symbol} (${p.timeframe})** live at \`${formatPrice(primary.price)}\` (${c.regime.regime}, Council \`${c.action}\` ${c.consensusScore}/100).`,
        '',
        `Ask me in your own words—like:`,
        `- *"What happened in the last few candles on ${primary.symbol}?"*`,
        `- *"Should I buy or sell ${primary.symbol}, or wait?"*`,
        `- *"What if I risk 2% on ${primary.symbol}?"* or *"What if price breaks ${formatPrice(p.bsl)}?"*`,
        `- *"Why did my last trade lose?"* or *"Is 3m scalping or 15m better today?"*`,
        `- *(Tip: you can also connect a Gemini, OpenAI, Groq, or local Ollama model via **⚙ AI Brain** above for full free-form LLM reasoning.)*`
      ].join('\n');
    }

    const sections: string[] = [];

    // Clause 1: Past Trade Loss / Performance Diagnostic
    if (parsed.askedPastTradeWhy) {
      const symTrades = (workerState.trades || []).filter(t => (t.symbol || '') === primary.symbol);
      const relevant: TradeRecord[] = (symTrades.length > 0 ? symTrades : (workerState.trades || [])).slice(0, 4);
      const losers = relevant.filter(t => t.pnl < 0);
      thinkingSteps.push(`Reviewed ${relevant.length} recent trade(s); ${losers.length} closed at a loss`);
      if (relevant.length === 0) {
        sections.push(`You don't have any closed trades recorded yet on ${primary.symbol} (total closed trades: ${workerState.trades.length}).`);
      } else {
        const last = losers[0] || relevant[0];
        const feeImpact = (last.feesPaid || 0) + (last.slippageCost || 0) + (last.spreadCost || 0);
        const lines = [
          `Looking at your recent **${last.symbol || primary.symbol}** ${last.type} trade (${formatPrice(last.entryPrice)} → ${formatPrice(last.exitPrice)}, **${last.pnl >= 0 ? '+' : ''}$${last.pnl.toFixed(2)}**):`,
          `- **Exit Trigger:** ${last.exitReason}${last.rMultiple !== undefined ? ` (\`${last.rMultiple}R\`)` : ''}.`,
          `- **Execution Cost Drag:** Fees + slippage + spread totaled \`$${feeImpact.toFixed(2)}\` vs gross PnL \`$${(last.grossPnl ?? last.pnl).toFixed(2)}\`.`
        ];
        if (last.exitReason.toLowerCase().includes('stop loss') && (last.mfePercent ?? 0) <= 0.1) {
          lines.push(`- **Lesson:** Price reversed immediately after entry (MFE ${last.mfePercent ?? 0}%), meaning entry happened against momentum/HTF flow or too tight inside chop.`);
        } else if (last.exitReason.toLowerCase().includes('trailing') && (last.mfePercent ?? 0) >= 0.8) {
          lines.push(`- **Lesson:** Price reached +${last.mfePercent}% favorable move before trailing stop triggered—consider letting trailing ATR breathe slightly wider or locking partial TP.`);
        }
        sections.push(lines.join('\n'));
      }
    }

    // Clause 2: Compare Multiple Assets
    if (parsed.askedCompare && comparisons.length > 0) {
      const all = [primary, ...comparisons].sort((a, b) => b.council.consensusScore - a.council.consensusScore);
      const winner = all[0];
      const rows = all.map(item => {
        const topPat = item.patterns.patterns[0]?.name || 'No clear pattern';
        return `- **${item.symbol}** @ \`${formatPrice(item.price)}\` → \`${item.council.action}\` (**${item.council.consensusScore}/100**, ${item.council.regime.regime}) · ${item.priceAction.netChangePct >= 0 ? '+' : ''}${item.priceAction.netChangePct}% recent move · RSI \`${item.patterns.rsi}\` · Pattern: *${topPat}*`;
      });
      sections.push([
        `Comparing **${all.map(x => x.symbol).join(' vs ')}** on **${p.timeframe}**:`,
        ...rows,
        `**Edge:** **${winner.symbol}** looks cleaner right now (${winner.council.action}, score ${winner.council.consensusScore}/100 — ${winner.council.summary}).`
      ].join('\n'));
    }

    // Clause 3: Watchlist Scan
    if (parsed.askedScan && watchlistTopPicks) {
      const actionable = watchlistTopPicks.filter(x => x.action !== 'HOLD');
      const header = actionable.length > 0
        ? `Found **${actionable.length} actionable setup(s)** across the watchlist on **${p.timeframe}**:`
        : `No watchlist symbol has a full Council trigger on **${p.timeframe}** right now—here are the closest setups ranked by conviction:`;
      sections.push([
        header,
        ...watchlistTopPicks.map(pk => `- **${pk.symbol}** @ \`${formatPrice(pk.price)}\`: \`${pk.action}\` [${pk.verdict} **${pk.score}/100**] · *${pk.topPattern}*`)
      ].join('\n'));
    }

    // Clause 3b: Trap / Fakeout Detection ("is this a trap?", "bull/bear trap?")
    if (parsed.askedTrap) {
      const trapFlags = c.vetoReasons.filter(r => /trap|false|sweep|overextended|cost/i.test(r));
      const hasTrap = trapFlags.length > 0 || Math.abs(c.kalmanZScore) > 2.0 || (pa.upperWickRejections >= 3 && primary.price >= p.vwap);
      thinkingSteps.push(`Evaluated bull/bear trap risk: ${hasTrap ? 'TRAP WARNING' : 'No active trap flags'}`);
      if (hasTrap) {
        const details: string[] = [];
        if (trapFlags.length > 0) details.push(`**Council Red Flag:** ${trapFlags.join('; ')}`);
        if (pa.upperWickRejections >= 2) details.push(`**Wick Rejection:** ${pa.upperWickRejections} upper-wick rejections near \`${formatPrice(pa.highPrice)}\` (BSL \`${formatPrice(p.bsl)}\`)`);
        if (pa.lowerWickRejections >= 2) details.push(`**Lower Sweep:** ${pa.lowerWickRejections} lower-wick rejections near \`${formatPrice(pa.lowPrice)}\` (SSL \`${formatPrice(p.ssl)}\`)`);
        if (Math.abs(c.kalmanZScore) > 1.8) details.push(`**Extension:** Kalman z-score is \`${c.kalmanZScore}\` (stretched from fair value \`${formatPrice(c.kalmanFairPrice)}\`)`);
        sections.push([
          `⚠️ **Yes — Trap / Fakeout Warning on ${primary.symbol} (${p.timeframe}) @ \`${formatPrice(primary.price)}\`:**`,
          ...details.map(d => `- ${d}`),
          `- **Wait for confirmation:** Only trust a breakout if a full candle closes cleanly outside \`${formatPrice(p.bsl)}\` / \`${formatPrice(p.ssl)}\` with RVOL > 1.15x.`
        ].join('\n'));
      } else {
        sections.push(`✅ **No active bull/bear trap detected on ${primary.symbol} (${p.timeframe})** right now (Kalman z=${c.kalmanZScore}, Council \`${c.action}\` ${c.consensusScore}/100). Watch BSL \`${formatPrice(p.bsl)}\` and SSL \`${formatPrice(p.ssl)}\` for wick sweeps.`);
      }
    }

    // Clause 4: Recent Candle Price Action ("what happened?", "why dropping/pumping?", "last candles")
    if (parsed.askedPriceAction) {
      thinkingSteps.push(`Synthesized ${pa.barsAnalyzed}-candle price action story (${pa.momentumState})`);
      const vsVwap = primary.price >= p.vwap ? 'holding above' : 'trading below';
      sections.push([
        `**Recent Price Action on ${primary.symbol} (${p.timeframe}):**`,
        `- ${pa.narrative}`,
        `- Momentum is currently **${pa.momentumState.replace('_', ' ').toLowerCase()}**, ${vsVwap} Session VWAP (\`${formatPrice(p.vwap)}\`) with RVOL \`${c.regime.rvol}x\` and order flow \`${q.signals.orderFlow.aggressiveFlow}\` (${q.signals.orderFlow.buySellImbalancePct}% imbalance).`
      ].join('\n'));
    }

    // Clause 5: Buy / Sell / Direction Decision
    if (parsed.askedDecision && !parsed.askedCompare) {
      const lines: string[] = [];
      if (parsed.askedBuy && !parsed.askedSell) {
        if (c.action === 'BUY') {
          lines.push(`**Yes — BUY is active on ${primary.symbol} (${p.timeframe})** @ \`${formatPrice(primary.price)}\` (**${c.consensusScore}/100** ${c.verdict}).`);
        } else if (c.action === 'SELL') {
          lines.push(`**No — avoid buying ${primary.symbol} right now.** The Council favors **SELL** (${c.consensusScore}/100) below VWAP \`${formatPrice(p.vwap)}\` (${c.regime.regime}).`);
        } else {
          const reason = c.vetoReasons[0] || c.votes.find(v => v.vote === 'SELL')?.reason || `Council score is ${c.consensusScore}/100`;
          lines.push(`**Hold off on buying ${primary.symbol} (${p.timeframe}) just yet.** At \`${formatPrice(primary.price)}\`, the Council is **HOLD** (${c.consensusScore}/100) because: *${reason}*.`);
        }
      } else if (parsed.askedSell && !parsed.askedBuy) {
        if (c.action === 'SELL') {
          lines.push(`**Yes — SELL/SHORT is active on ${primary.symbol} (${p.timeframe})** @ \`${formatPrice(primary.price)}\` (**${c.consensusScore}/100** ${c.verdict}).`);
        } else if (c.action === 'BUY') {
          lines.push(`**No — avoid shorting ${primary.symbol} right now.** The Council is **BUY** (${c.consensusScore}/100) above VWAP \`${formatPrice(p.vwap)}\`.`);
        } else {
          const reason = c.vetoReasons[0] || c.votes.find(v => v.vote === 'BUY')?.reason || `Council score is ${c.consensusScore}/100`;
          lines.push(`**Wait before shorting ${primary.symbol} (${p.timeframe}).** Current stance at \`${formatPrice(primary.price)}\` is **HOLD** (${c.consensusScore}/100): *${reason}*.`);
        }
      } else {
        const lean = c.action !== 'HOLD' ? c.action : p.overallBias !== 'NEUTRAL' ? `LEAN ${p.overallBias}` : 'NEUTRAL / RANGE';
        lines.push(`**${primary.symbol} (${p.timeframe}) Outlook:** \`${lean}\` at \`${formatPrice(primary.price)}\` (Council **${c.consensusScore}/100**, ${c.regime.regime}).`);
      }

      if (!parsed.isSimpleMode) {
        lines.push(`- **Context:** Price vs VWAP \`${formatPrice(p.vwap)}\` · Kalman Fair Value \`${formatPrice(c.kalmanFairPrice)}\` (z=${c.kalmanZScore >= 0 ? '+' : ''}${c.kalmanZScore}) · RSI \`${p.rsi}\` · MTF: ${primary.mtfMatrix.map(m => `${m.timeframe} ${m.bias}`).join(', ')}.`);
      }
      if (c.action !== 'HOLD' && diag?.suggestedStopLoss && diag?.suggestedTakeProfit) {
        const risk = Math.abs(primary.price - diag.suggestedStopLoss);
        const reward = Math.abs(diag.suggestedTakeProfit - primary.price);
        const rr = risk > 0 ? (reward / risk).toFixed(2) : '2.00';
        lines.push(`- **Active Plan:** Entry \`${formatPrice(primary.price)}\` | SL \`${formatPrice(diag.suggestedStopLoss)}\` | TP \`${formatPrice(diag.suggestedTakeProfit)}\` (**1:${rr} R:R**).`);
      } else {
        lines.push(`- **Trigger to Watch:** Bullish entry only above \`${formatPrice(Math.max(p.vwap, p.emaSlow))}\` toward \`${formatPrice(p.bsl)}\`; bearish entry only below \`${formatPrice(Math.min(p.vwap, p.supportLevels[0] ?? p.ssl))}\` toward \`${formatPrice(p.ssl)}\`.`);
      }
      sections.push(lines.join('\n'));
    }

    // Clause 6: Specific Price Level / What-If Analysis
    if (parsed.askedLevels) {
      const lvl = parsed.priceMentions[0];
      const lines: string[] = [];
      if (lvl !== undefined) {
        const pct = primary.price > 0 ? ((lvl - primary.price) / primary.price) * 100 : 0;
        lines.push(`**Scenario Analysis for \`${formatPrice(lvl)}\` on ${primary.symbol} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% from \`${formatPrice(primary.price)}\`):**`);
        if (lvl > primary.price) {
          lines.push(lvl >= p.bsl
            ? `- Clearing \`${formatPrice(lvl)}\` breaks Buy-Side Liquidity (\`${formatPrice(p.bsl)}\`). Watch if the candle closes above with RVOL > 1.15x for breakout continuation—if it wicks above and closes back below \`${formatPrice(p.bsl)}\`, that's a bearish BSL sweep trap.`
            : `- \`${formatPrice(lvl)}\` sits below BSL (\`${formatPrice(p.bsl)}\`) near resistance \`${formatPrice(p.resistanceLevels[0] ?? p.bsl)}\`. A clean close above opens room toward \`${formatPrice(p.bsl)}\`.`);
        } else {
          lines.push(lvl <= p.ssl
            ? `- Dropping to \`${formatPrice(lvl)}\` sweeps Sell-Side Liquidity (\`${formatPrice(p.ssl)}\`). Either a sharp lower-wick reclaim triggers a bounce back toward VWAP \`${formatPrice(p.vwap)}\`, or a full-body close below confirms bearish continuation.`
            : `- \`${formatPrice(lvl)}\` sits above SSL (\`${formatPrice(p.ssl)}\`) near support \`${formatPrice(p.supportLevels[0] ?? p.ssl)}\`.`);
        }
      } else {
        lines.push(`**Key Levels on ${primary.symbol} (${p.timeframe}) @ \`${formatPrice(primary.price)}\`:**`);
      }
      lines.push(`- **Support / SSL:** ${p.supportLevels.slice(0, 3).map(formatPrice).join(', ') || formatPrice(p.ssl)} (SSL \`${formatPrice(p.ssl)}\`) · **Resistance / BSL:** ${p.resistanceLevels.slice(0, 3).map(formatPrice).join(', ') || formatPrice(p.bsl)} (BSL \`${formatPrice(p.bsl)}\`)`);
      lines.push(`- **VWAP & Value:** VWAP \`${formatPrice(p.vwap)}\`${p.volumeProfile ? ` · POC \`${formatPrice(p.volumeProfile.poc)}\` (VAL \`${formatPrice(p.volumeProfile.val)}\` – VAH \`${formatPrice(p.volumeProfile.vah)}\`)` : ''}`);
      if (diag?.suggestedStopLoss && diag?.suggestedTakeProfit) {
        lines.push(`- **Suggested SL / TP:** SL \`${formatPrice(diag.suggestedStopLoss)}\` | TP \`${formatPrice(diag.suggestedTakeProfit)}\` (ATR \`${formatPrice(p.atr)}\`)`);
      }
      sections.push(lines.join('\n'));
    }

    // Clause 7: Pattern Check & Pattern Education
    if (parsed.askedPatterns) {
      const lines: string[] = [];
      if (parsed.matchedPatternGuides.length > 0) {
        for (const g of parsed.matchedPatternGuides.slice(0, 2)) {
          const hits: DetectedPattern[] = p.patterns.filter(pat => g.matchPatternName.test(pat.name));
          if (hits.length > 0) {
            lines.push(`**Yes — \`${g.title}\` is currently visible on ${primary.symbol} (${p.timeframe}):**`);
            hits.forEach(h => lines.push(`- ${h.bias === 'BULLISH' ? '▲' : h.bias === 'BEARISH' ? '▼' : '◆'} **${h.name}** [${h.status} · ${h.confidence}%] — ${h.description}`));
          } else {
            lines.push(`**No \`${g.title}\` is confirmed on ${primary.symbol} (${p.timeframe}) right now.**`);
          }
          if (parsed.askedConceptExplain || hits.length === 0) {
            lines.push(`- *How to read it:* ${g.guide}`);
          }
        }
      }
      if (p.patterns.length > 0) {
        lines.push(`**Active Patterns on ${primary.symbol} (${p.timeframe}):**`);
        p.patterns.slice(0, 5).forEach(pat => {
          lines.push(`- ${pat.bias === 'BULLISH' ? '▲' : pat.bias === 'BEARISH' ? '▼' : '◆'} **${pat.name}** [${pat.status} · ${pat.confidence}%] — ${pat.description}`);
        });
      } else if (parsed.matchedPatternGuides.length === 0) {
        lines.push(`No strong chart or candlestick reversal pattern is forming on ${primary.symbol} (${p.timeframe}) right now—price is consolidating between \`${formatPrice(p.ssl)}\` and \`${formatPrice(p.bsl)}\`.`);
      }
      sections.push(lines.join('\n'));
    }

    // Clause 8: Custom Risk / Position Sizing Math
    if (parsed.askedRiskMath) {
      const equity = parsed.customCapitalUsd ?? workerState.equity;
      const riskPct = Math.min(10, Math.max(0.1, parsed.customRiskPct ?? workerState.settings.riskPerTradePercent ?? 0.5));
      const riskUsd = (equity * riskPct) / 100;
      const sl = diag?.suggestedStopLoss ?? (primary.price - p.atr * 2);
      const tp = diag?.suggestedTakeProfit ?? (primary.price + Math.abs(primary.price - sl) * 2.5);
      const stopDist = Math.max(primary.price * 0.001, Math.abs(primary.price - sl));
      const qty = riskUsd / stopDist;
      const notional = qty * primary.price;
      const rr = Math.abs(tp - primary.price) / stopDist;
      const costFrac = computeRoundTripCostFrac(resolveSymbolCostRates(primary.symbol, workerState.settings));
      const estFees = notional * costFrac;
      const estNetProfit = riskUsd * rr - estFees;
      thinkingSteps.push(`Calculated sizing for ${riskPct}% risk on $${equity.toFixed(0)} equity`);
      sections.push([
        `**Position Sizing & Risk Math for ${primary.symbol} (${riskPct}% risk on \`$${equity.toFixed(2)}\`):**`,
        `- **Max Loss (1R Risk):** \`$${riskUsd.toFixed(2)}\` with stop distance \`${formatPrice(stopDist)}\` (${((stopDist / primary.price) * 100).toFixed(2)}% from \`${formatPrice(primary.price)}\`).`,
        `- **Calculated Size:** \`${qty.toFixed(4)}\` units (\`$${notional.toFixed(2)}\` notional) · Est. round-trip fees: \`$${estFees.toFixed(2)}\`.`,
        `- **If TP (\`${formatPrice(tp)}\`, 1:${rr.toFixed(2)}) hits:** Est. net profit **+\`$${estNetProfit.toFixed(2)}\`**.`
      ].join('\n'));
    }

    // Clause 9: Scalping vs Swing / Timeframe Suitability
    if (parsed.askedScalpVsSwing && tfSuitability) {
      const best = [...tfSuitability].sort((a, b) => (b.action !== 'HOLD' ? 1 : 0) - (a.action !== 'HOLD' ? 1 : 0) || b.score - a.score || a.costRatioPct - b.costRatioPct)[0];
      sections.push([
        `**Timeframe Comparison (Scalp vs Swing) for ${primary.symbol}:**`,
        ...tfSuitability.map(t => `- **${t.timeframe}:** ATR \`${t.atrPct}%\` · ADX \`${t.adx}\` · Fee/Stop drag \`${t.costRatioPct}%\` · Council \`${t.action}\` (${t.score}/100)`),
        `**Recommendation:** **${best.timeframe}** currently offers the cleanest edge/cost balance${best.timeframe === '3m' ? ' for active scalping' : ' for intraday swing setups'}.`
      ].join('\n'));
    }

    // Clause 10: Why / Diagnostics
    if (parsed.askedWhy && !parsed.askedPastTradeWhy) {
      const reason = c.vetoReasons[0] || c.votes.find(v => v.agent === 'Risk Critic')?.reason || c.summary;
      sections.push([
        `**Why ${primary.symbol} (${p.timeframe}) is \`${c.action}\` (${c.consensusScore}/100):** ${reason}.`,
        ...c.votes.map(v => `- **${v.agent}** (\`${v.veto ? 'VETO' : v.vote}\`, ${v.confidence}%): ${v.reason}`)
      ].join('\n'));
    }

    // Clause 11: Indicators
    if (parsed.indicatorTerms.length > 0) {
      const lines: string[] = [`**Indicator Readings on ${primary.symbol} (${p.timeframe}):**`];
      if (parsed.indicatorTerms.includes('RSI')) lines.push(`- **RSI(14):** \`${p.rsi}\` (${p.rsi >= 70 ? 'Overbought' : p.rsi <= 30 ? 'Oversold' : p.rsi >= 52 ? 'Bullish momentum' : 'Neutral/Bearish'}, divergence: ${q.signals.rsi.divergence}).`);
      if (parsed.indicatorTerms.includes('ADX')) lines.push(`- **ADX(14):** \`${c.regime.adx}\` (Regime \`${c.regime.regime}\`).`);
      if (parsed.indicatorTerms.includes('VWAP')) lines.push(`- **VWAP:** \`${formatPrice(p.vwap)}\` (price is ${primary.price >= p.vwap ? 'above' : 'below'} session fair value).`);
      if (parsed.indicatorTerms.includes('EMA')) lines.push(`- **EMAs:** EMA9 \`${formatPrice(p.emaFast)}\` ${p.emaFast >= p.emaSlow ? '>' : '<'} EMA21 \`${formatPrice(p.emaSlow)}\`${p.emaMacro ? `, EMA200 \`${formatPrice(p.emaMacro)}\`` : ''}.`);
      if (parsed.indicatorTerms.includes('RVOL')) lines.push(`- **RVOL:** \`${c.regime.rvol}x\`.`);
      if (parsed.indicatorTerms.includes('KALMAN')) lines.push(`- **Kalman Fair Value:** \`${formatPrice(c.kalmanFairPrice)}\` (z=${c.kalmanZScore}).`);
      if (parsed.indicatorTerms.includes('BB')) lines.push(`- **Bollinger Width:** \`${p.bbWidthPct}%\` (${q.signals.volatility.state}).`);
      sections.push(lines.join('\n'));
    }

    // Clause 12: MTF / Macro News / Portfolio / Arena
    if (parsed.askedMtf) {
      sections.push([
        `**Multi-Timeframe Bias for ${primary.symbol}:**`,
        ...primary.mtfMatrix.map(m => `- **${m.timeframe}:** \`${m.bias}\` (RSI ${m.rsi}, ADX ${m.adx})`)
      ].join('\n'));
    }
    if (parsed.askedNews && macroSnap) {
      sections.push([
        `**Macro News Regime (\`${macroSnap.overallRegime}\`):** Gold \`${macroSnap.buckets.gold.score}\` · Crypto \`${macroSnap.buckets.crypto.score}\` · India \`${macroSnap.buckets.india.score}\``,
        ...macroSnap.headlines.slice(0, 4).map(h => `- *${h.source}:* ${h.title}`)
      ].join('\n'));
    }
    if (parsed.askedPortfolio && !parsed.askedPastTradeWhy) {
      sections.push([
        `**Portfolio Snapshot:** Equity \`$${workerState.equity.toFixed(2)}\` · ${workerState.positions.length}/${workerState.maxConcurrentPositions} open positions · Win Rate **${perf.winRate}%** (${perf.totalTrades} trades, Net \`${workerState.realizedPnl >= 0 ? '+' : ''}$${workerState.realizedPnl.toFixed(2)}\`).`,
        ...workerState.positions.map(pos => `- **${pos.side || 'LONG'} ${pos.symbol}** @ \`${formatPrice(pos.entryPrice)}\` (SL \`${pos.stopLoss ? formatPrice(pos.stopLoss) : 'N/A'}\` | TP \`${pos.takeProfit ? formatPrice(pos.takeProfit) : 'N/A'}\`)`)
      ].join('\n'));
    }
    if (parsed.askedArena && arenaRankings.length > 0) {
      sections.push([
        `**Strategy Arena Backtest (${primary.symbol} ${p.timeframe} · ${ctx.arenaRegime}):**`,
        ...arenaRankings.map((r, i) => `${i + 1}. **${r.name}** — Score **${r.score}** | Return \`${r.pnlPct.toFixed(2)}%\` | Sharpe \`${r.sharpe.toFixed(2)}\` | WR \`${r.wr.toFixed(1)}%\``)
      ].join('\n'));
    }

    // Fallback for open-ended questions: compose a fresh, natural-language answer using live candle flow + structure + council
    if (sections.length === 0) {
      const inPlainWords = parsed.isSimpleMode || parsed.askedConceptExplain;
      const toneLine = inPlainWords
        ? `In simple terms, **${primary.symbol} (${p.timeframe})** at \`${formatPrice(primary.price)}\` is in a **${c.regime.regime.toLowerCase().replace('_', ' ')}** phase, and the 5-Agent Council says **${c.action}** (${c.consensusScore}/100).`
        : `Here is my live read on **${primary.symbol} (${p.timeframe})** @ \`${formatPrice(primary.price)}\` in response to *"${ctx.message}"*:`;
      const lines = [
        toneLine,
        `- **Short-Term Flow:** ${pa.narrative}`,
        `- **Structure & Value:** ${primary.price >= p.vwap ? 'Above' : 'Below'} VWAP (\`${formatPrice(p.vwap)}\`), Kalman fair value \`${formatPrice(c.kalmanFairPrice)}\` (z=${c.kalmanZScore}), RSI \`${p.rsi}\`, ADX \`${c.regime.adx}\`.`,
        `- **Patterns & Key Zones:** ${p.patterns.length > 0 ? p.patterns.slice(0, 3).map(x => `${x.name} (${x.confidence}%)`).join(', ') : 'Consolidation'} · Support \`${formatPrice(p.supportLevels[0] ?? p.ssl)}\` / Resistance \`${formatPrice(p.resistanceLevels[0] ?? p.bsl)}\`.`,
        `- **Council Verdict:** \`${c.action}\` [${c.verdict} ${c.consensusScore}/100] — ${c.summary}.`
      ];
      sections.push(lines.join('\n'));
    }

    return sections.join('\n\n');
  }

  private async tryLlmWithTools(
    userMessage: string,
    history: ChatTurn[],
    ctx: {
      parsed: ParsedClauses;
      primary: Awaited<ReturnType<QuantChatAgent['analyzeSingleAsset']>>;
      comparisons: Array<Awaited<ReturnType<QuantChatAgent['analyzeSingleAsset']>>>;
      macroSnap: MacroNewsSnapshot | null;
      watchlistTopPicks?: ChatQuickMetrics['watchlistTopPicks'];
      tfSuitability?: Awaited<ReturnType<QuantChatAgent['evaluateTimeframeSuitability']>>;
      arenaRankings: Array<{ name: string; score: number; pnlPct: number; sharpe: number; pf: number; wr: number }>;
      workerState: ReturnType<PaperTrader['getState']>;
      perf: ReturnType<typeof PerformanceAnalyticsEngine.analyze>;
    },
    toolsUsed: ChatToolTrace[],
    thinkingSteps: string[]
  ): Promise<{ text: string; providerLabel: string } | undefined> {
    const resolved = this.aiConfigStore.getResolved();
    if (!resolved.apiKey && resolved.provider !== 'ollama') return undefined;

    const p = ctx.primary.patterns;
    const c = ctx.primary.council;

    const patText = p.patterns.length > 0
      ? p.patterns.slice(0, 6).map(x => `${x.name} [${x.bias}, ${x.status}, ${x.confidence}%]: ${x.description}`).join('\n  - ')
      : 'None confirmed (equilibrium)';

    const briefLines: string[] = [
      `TARGET SYMBOL: ${ctx.primary.symbol} (${p.timeframe}) | LIVE PRICE: ${formatPrice(ctx.primary.price)}`,
      `REGIME & INDICATORS: ${c.regime.regime} | ADX=${c.regime.adx} | RSI=${p.rsi} | ATR=${formatPrice(p.atr)} (${c.regime.atrPercent}%) | RVOL=${c.regime.rvol}x | KalmanFair=${formatPrice(c.kalmanFairPrice)} (z=${c.kalmanZScore})`,
      `RECENT 8-BAR PRICE ACTION: ${ctx.primary.priceAction.narrative}`,
      `DETECTED CHART & SMC PATTERNS ON ${ctx.primary.symbol}:\n  - ${patText}`,
      `KEY LEVELS ON ${ctx.primary.symbol}: VWAP=${formatPrice(p.vwap)} | SSL=${formatPrice(p.ssl)} | BSL=${formatPrice(p.bsl)} | Support=[${p.supportLevels.slice(0, 3).map(formatPrice).join(', ')}] | Resistance=[${p.resistanceLevels.slice(0, 3).map(formatPrice).join(', ')}]`,
      `5-AGENT COUNCIL ON ${ctx.primary.symbol}: Action=${c.action} | Verdict=${c.verdict} (${c.consensusScore}/100) | SuggestedSL=${c.signal.diagnostics?.suggestedStopLoss ?? 'N/A'} | SuggestedTP=${c.signal.diagnostics?.suggestedTakeProfit ?? 'N/A'} | Veto=[${c.vetoReasons.join('; ') || 'None'}]`,
      `COUNCIL AGENT VOTES: ${c.votes.map(v => `${v.agent}=${v.veto ? 'VETO' : v.vote}(${v.confidence}%: ${v.reason})`).join(' | ')}`,
      `MTF MATRIX (${ctx.primary.symbol}): ${ctx.primary.mtfMatrix.map(m => `${m.timeframe}:${m.bias}(RSI ${m.rsi})`).join(' | ')}`
    ];

    if (ctx.comparisons.length > 0) {
      briefLines.push(
        `COMPARISON ASSETS:\n` +
        ctx.comparisons.map(x => `  - ${x.symbol} (${p.timeframe}) @ ${formatPrice(x.price)}: Council=${x.council.action}(${x.council.consensusScore}/100), Regime=${x.council.regime.regime}, RSI=${x.patterns.rsi}, TopPattern=${x.patterns.patterns[0]?.name || 'None'}`).join('\n')
      );
    }
    if (ctx.watchlistTopPicks && ctx.watchlistTopPicks.length > 0) {
      briefLines.push(
        `WATCHLIST SCAN TOP PICKS (${p.timeframe}):\n` +
        ctx.watchlistTopPicks.map(pk => `  - ${pk.symbol} @ ${formatPrice(pk.price)}: ${pk.action} [${pk.verdict} ${pk.score}/100] (${pk.topPattern})`).join('\n')
      );
    }
    if (ctx.tfSuitability) {
      briefLines.push(`TIMEFRAME SUITABILITY (${ctx.primary.symbol}): ${ctx.tfSuitability.map(t => `${t.timeframe}:ATR=${t.atrPct}%,FeeDrag=${t.costRatioPct}%,Council=${t.action}(${t.score})`).join(' | ')}`);
    }
    if (ctx.arenaRankings.length > 0) {
      briefLines.push(`STRATEGY ARENA BACKTEST: ${ctx.arenaRankings.map(r => `${r.name}(Score=${r.score},Ret=${r.pnlPct.toFixed(2)}%,WR=${r.wr.toFixed(1)}%)`).join(' | ')}`);
    }
    if (ctx.macroSnap && (ctx.parsed.askedNews || Math.abs(ctx.macroSnap.buckets.gold.score) >= 20 || Math.abs(ctx.macroSnap.buckets.crypto.score) >= 20)) {
      briefLines.push(`MACRO NEWS (${ctx.macroSnap.overallRegime}): Gold=${ctx.macroSnap.buckets.gold.score}, Crypto=${ctx.macroSnap.buckets.crypto.score}, India=${ctx.macroSnap.buckets.india.score}`);
    }
    if (ctx.parsed.askedPortfolio || ctx.parsed.askedPastTradeWhy || ctx.parsed.askedRiskMath) {
      const openStr = ctx.workerState.positions.map(pos => `${pos.symbol} ${pos.side} @ ${formatPrice(pos.entryPrice)} (SL ${pos.stopLoss ?? 'N/A'}, TP ${pos.takeProfit ?? 'N/A'})`).join(' | ') || 'None';
      const closedStr = (ctx.workerState.trades || []).slice(0, 4).map(t => `${t.symbol || 'ASSET'} ${t.type} ${formatPrice(t.entryPrice)}->${formatPrice(t.exitPrice)} PnL=$${t.pnl.toFixed(2)} (${t.exitReason})`).join(' | ') || 'None';
      briefLines.push(`PORTFOLIO AUDIT: Equity=$${ctx.workerState.equity.toFixed(2)}, RiskPerTrade=${ctx.workerState.settings.riskPerTradePercent}%, WinRate=${ctx.perf.winRate}%, Open=[${openStr}], RecentClosed=[${closedStr}]`);
    }
    if (ctx.parsed.askedWhy && ctx.workerState.rejectedSetups?.length) {
      briefLines.push(`RECENT REJECTIONS: ${ctx.workerState.rejectedSetups.slice(0, 3).map(r => `${r.symbol}:${r.reasons[0]}`).join(' | ')}`);
    }

    const telemetryBrief = briefLines.join('\n');
    const isConceptualOnly =
      (ctx.parsed.isGreeting || (ctx.parsed.askedConceptExplain && !ctx.parsed.askedDecision && !ctx.parsed.askedPriceAction && !ctx.parsed.askedLevels));

    const systemPrompt = isConceptualOnly
      ? [
          'You are AetherQuant AI — an intelligent trading mentor and quantitative analyst.',
          'First think briefly inside <thought>...</thought> about what the user is asking, then write a clear, conversational, helpful answer after </thought>.',
          `Active workspace chart is ${ctx.primary.symbol} (${p.timeframe}) @ ${formatPrice(ctx.primary.price)} — only mention it if helpful as a quick example.`
        ].join(' ')
      : [
          'You are AetherQuant AI — a sharp, conversational senior quantitative trader and chart-pattern analyst.',
          'Think step-by-step inside <thought>...</thought> first: (1) identify what the user is actually asking, (2) evaluate the key evidence, contradictions, and risks in the LIVE BRIEFING, (3) decide your direct answer.',
          `After </thought>, write a clear, natural, concise Markdown response answering ONLY what the user asked about ${ctx.primary.symbol} (do NOT dump generic recaps or confuse trades of other symbols).`,
          'Base every price, pattern, and indicator strictly on the verified briefing.'
        ].join(' ');

    const extractThoughtAndAnswer = (raw: string): string => {
      const m = raw.match(/<thought>([\s\S]*?)<\/thought>/i);
      if (m && m[1]) {
        const thoughts = m[1]
          .split(/\r?\n/)
          .map(s => s.replace(/^[-*\d.)\s]+/, '').trim())
          .filter(Boolean);
        if (thoughts.length > 0) {
          thinkingSteps.splice(0, thinkingSteps.length, ...thoughts.slice(0, 6));
        }
      }
      return raw
        .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
        .replace(/<\/?answer>/gi, '')
        .trim();
    };

    const recentHistory = history.slice(-4).map(h => `${h.role.toUpperCase()}: ${h.content}`).join('\n');
    const userPayload = isConceptualOnly
      ? userMessage
      : `LIVE BRIEFING:\n${telemetryBrief}\n\nUSER QUESTION: ${userMessage}`;
    const prompt = `${systemPrompt}\n\nRECENT CHAT:\n${recentHistory}\n\n${userPayload}`;

    const controller = new AbortController();
    const timeoutMs = resolved.provider === 'ollama' ? 45000 : 18000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      if (resolved.provider === 'gemini' && resolved.apiKey) {
        const res = await fetch(`${resolved.baseUrl}/v1beta/models/${encodeURIComponent(resolved.model)}:generateContent?key=${encodeURIComponent(resolved.apiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
          signal: controller.signal
        });
        if (res.ok) {
          const data = (await res.json()) as any;
          const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          const text = rawText ? extractThoughtAndAnswer(rawText) : '';
          if (text) {
            toolsUsed.push({ tool: `LLM (${resolved.model})`, status: 'OK', detail: 'Grounded synthesis' });
            return { text, providerLabel: `Gemini · ${resolved.model}` };
          }
        }
      } else if ((resolved.provider === 'openai' || resolved.provider === 'openai_compatible') && resolved.apiKey) {
        const res = await fetch(`${resolved.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${resolved.apiKey}` },
          body: JSON.stringify({
            model: resolved.model,
            messages: [
              { role: 'system', content: systemPrompt },
              ...history.slice(-4).map(h => ({ role: h.role, content: h.content })),
              { role: 'user', content: userPayload }
            ],
            max_tokens: 900,
            temperature: 0.3
          }),
          signal: controller.signal
        });
        if (res.ok) {
          const data = (await res.json()) as any;
          const rawText = data?.choices?.[0]?.message?.content?.trim();
          const text = rawText ? extractThoughtAndAnswer(rawText) : '';
          if (text) {
            toolsUsed.push({ tool: `LLM (${resolved.model})`, status: 'OK', detail: 'Grounded synthesis' });
            return { text, providerLabel: resolved.model };
          }
        }
      } else if (resolved.provider === 'ollama') {
        const res = await fetch(`${resolved.baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: resolved.model,
            stream: false,
            keep_alive: '30m',
            options: { temperature: 0.3, num_predict: 900 },
            messages: [
              { role: 'system', content: systemPrompt },
              ...history.slice(-4).map(h => ({ role: h.role, content: h.content })),
              { role: 'user', content: userPayload }
            ]
          }),
          signal: controller.signal
        });
        if (res.ok) {
          const data = (await res.json()) as any;
          const rawText = data?.message?.content?.trim();
          const text = rawText ? extractThoughtAndAnswer(rawText) : '';
          if (text) {
            toolsUsed.push({ tool: `Ollama (${resolved.model})`, status: 'OK', detail: 'Local LLM reasoning' });
            return { text, providerLabel: `Ollama · ${resolved.model}` };
          }
        }
      }
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
    return undefined;
  }
}
