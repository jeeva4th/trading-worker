import { normalizeSymbolPair, parseTradingViewInput } from '../utils/tradingviewParser';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ConversationMemoryState {
  activeSymbol: string;
  activeTimeframe: string;
  lastIntent: string;
  lastUpdatedAt: number;
  recentTopics: string[];
}

export type MarketAssetClass = 'CRYPTO' | 'COMMODITY' | 'INDEX' | 'FOREX' | 'STOCK' | 'FNO';

export interface ResolvedAssetInfo {
  symbol: string;
  assetClass: MarketAssetClass;
  exchangeHint: string;
  isFnoQuery: boolean;
}

export interface ParsedUserIntent {
  rawMessage: string;
  normalizedTokens: string[];
  primaryAsset: ResolvedAssetInfo;
  symbols: string[];
  timeframe: string;
  isGreeting: boolean;
  isSimpleMode: boolean;
  askedFullAnalysis: boolean;
  askedBestAsset: boolean;
  askedCompare: boolean;
  askedAgentsStatus: boolean;
  askedWhyDecision: boolean;
  askedLearningHistory: boolean;
  askedWhyLosing: boolean;
  askedStrategyExpectancy: boolean;
  askedPortfolio: boolean;
  askedOpenPositions: boolean;
  askedPendingOrders: boolean;
  askedRiskExposure: boolean;
  askedDailyReport: boolean;
  askedDataHealth: boolean;
  askedBestAgent: boolean;
  askedRecentLosses: boolean;
  askedSupportedAssets: boolean;
  askedLiquidity: boolean;
  askedLevels: boolean;
  askedPatterns: boolean;
  askedMtf: boolean;
  askedNews: boolean;
  askedPriceAction: boolean;
  askedFno: boolean;
  askedConceptOnly: boolean;
  customRiskPct: number | null;
  customCapitalUsd: number | null;
}

const UNIVERSAL_ASSETS: Array<{
  regex: RegExp;
  fuzzy?: string[];
  symbol: string;
  assetClass: MarketAssetClass;
  exchangeHint: string;
}> = [
  // Commodities
  { regex: /\b(xau\/?usd|xauusd|xau|gold)\b/i, fuzzy: ['gold', 'xauusd'], symbol: 'XAU/USD', assetClass: 'COMMODITY', exchangeHint: 'OANDA / Binance Futures' },
  { regex: /\b(xag\/?usd|xagusd|silver)\b/i, fuzzy: ['silver'], symbol: 'XAG/USD', assetClass: 'COMMODITY', exchangeHint: 'Commodity CFD / Spot' },
  { regex: /\b(crude\s*oil|usoil|wti|brent|oil)\b/i, fuzzy: ['crude', 'wti'], symbol: 'USOIL', assetClass: 'COMMODITY', exchangeHint: 'NYMEX / ICE' },
  { regex: /\b(natural\s*gas|natgas|ngas)\b/i, symbol: 'NGAS', assetClass: 'COMMODITY', exchangeHint: 'NYMEX' },
  // Crypto
  { regex: /\b(btc\/?usdt|btcusdt|bitcoin|btc)\b/i, fuzzy: ['bitcoin', 'btcusdt'], symbol: 'BTC/USDT', assetClass: 'CRYPTO', exchangeHint: 'Binance Spot' },
  { regex: /\b(eth\/?usdt|ethusdt|ethereum|eth)\b/i, fuzzy: ['ethereum', 'ethusdt'], symbol: 'ETH/USDT', assetClass: 'CRYPTO', exchangeHint: 'Binance Spot' },
  { regex: /\b(sol\/?usdt|solusdt|solana|sol)\b/i, fuzzy: ['solana', 'solusdt'], symbol: 'SOL/USDT', assetClass: 'CRYPTO', exchangeHint: 'Binance Spot' },
  { regex: /\b(bnb\/?usdt|bnbusdt|binance\s*coin|bnb)\b/i, fuzzy: ['bnbusdt'], symbol: 'BNB/USDT', assetClass: 'CRYPTO', exchangeHint: 'Binance Spot' },
  { regex: /\b(xrp\/?usdt|xrpusdt|ripple|xrp)\b/i, fuzzy: ['ripple', 'xrpusdt'], symbol: 'XRP/USDT', assetClass: 'CRYPTO', exchangeHint: 'Binance Spot' },
  { regex: /\b(doge\/?usdt|dogecoin|doge)\b/i, symbol: 'DOGE/USDT', assetClass: 'CRYPTO', exchangeHint: 'Binance Spot' },
  // Indian Indices
  { regex: /\b(bank\s*nifty|banknifty|nsebank)\b/i, fuzzy: ['banknifty', 'bnknifty'], symbol: 'BANKNIFTY', assetClass: 'INDEX', exchangeHint: 'NSE India' },
  { regex: /\b(fin\s*nifty|finnifty)\b/i, fuzzy: ['finnifty'], symbol: 'FINNIFTY', assetClass: 'INDEX', exchangeHint: 'NSE India' },
  { regex: /\b(midcp\s*nifty|midcpnifty|midcap\s*nifty)\b/i, symbol: 'MIDCPNIFTY', assetClass: 'INDEX', exchangeHint: 'NSE India' },
  { regex: /\b(nifty\s*50|nifty50|nifty|nfty)\b/i, fuzzy: ['nifty', 'nifty50'], symbol: 'NIFTY50', assetClass: 'INDEX', exchangeHint: 'NSE India' },
  { regex: /\b(sensex|bsesn)\b/i, fuzzy: ['sensex'], symbol: 'SENSEX', assetClass: 'INDEX', exchangeHint: 'BSE India' },
  { regex: /\b(india\s*vix|indiavix)\b/i, symbol: 'INDIAVIX', assetClass: 'INDEX', exchangeHint: 'NSE India' },
  // Global Indices
  { regex: /\b(s&p\s*500|sp500|spx|spy)\b/i, symbol: 'SPX', assetClass: 'INDEX', exchangeHint: 'US Index / NYSE' },
  { regex: /\b(nasdaq|ndx|qqq|nq100)\b/i, symbol: 'NDX', assetClass: 'INDEX', exchangeHint: 'NASDAQ' },
  { regex: /\b(dow\s*jones|djia|dji|us30)\b/i, symbol: 'DJI', assetClass: 'INDEX', exchangeHint: 'NYSE / Dow' },
  // Forex
  { regex: /\b(eur\/?usd|eurusd)\b/i, symbol: 'EUR/USD', assetClass: 'FOREX', exchangeHint: 'FX Spot' },
  { regex: /\b(gbp\/?usd|gbpusd)\b/i, symbol: 'GBP/USD', assetClass: 'FOREX', exchangeHint: 'FX Spot' },
  { regex: /\b(usd\/?jpy|usdjpy)\b/i, symbol: 'USD/JPY', assetClass: 'FOREX', exchangeHint: 'FX Spot' },
  { regex: /\b(usd\/?inr|usdinr)\b/i, symbol: 'USD/INR', assetClass: 'FOREX', exchangeHint: 'FX Spot' },
  // Major US & Indian Stocks
  { regex: /\b(aapl|apple)\b/i, symbol: 'AAPL', assetClass: 'STOCK', exchangeHint: 'NASDAQ' },
  { regex: /\b(nvda|nvidia)\b/i, symbol: 'NVDA', assetClass: 'STOCK', exchangeHint: 'NASDAQ' },
  { regex: /\b(tsla|tesla)\b/i, symbol: 'TSLA', assetClass: 'STOCK', exchangeHint: 'NASDAQ' },
  { regex: /\b(msft|microsoft)\b/i, symbol: 'MSFT', assetClass: 'STOCK', exchangeHint: 'NASDAQ' },
  { regex: /\b(reliance)\b/i, symbol: 'RELIANCE.NS', assetClass: 'STOCK', exchangeHint: 'NSE India' },
  { regex: /\b(tcs)\b/i, symbol: 'TCS.NS', assetClass: 'STOCK', exchangeHint: 'NSE India' },
  { regex: /\b(hdfcbank|hdfc\s*bank)\b/i, symbol: 'HDFCBANK.NS', assetClass: 'STOCK', exchangeHint: 'NSE India' },
  { regex: /\b(infy|infosys)\b/i, symbol: 'INFY.NS', assetClass: 'STOCK', exchangeHint: 'NSE India' }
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

export function tokenizeNlu(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9/.:%$\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

export function hasFuzzyTerm(tokens: string[], targets: string[], maxDist = 1): boolean {
  for (const tok of tokens) {
    const clean = tok.replace(/[^a-z0-9]/g, '');
    if (clean.length < 2) continue;
    for (const tgt of targets) {
      if (clean === tgt) return true;
      if (tgt.length >= 4 && clean.length >= 4) {
        const limit = tgt.length >= 7 ? Math.min(2, maxDist + 1) : maxDist;
        if (levenshtein(clean, tgt) <= limit) return true;
      }
    }
  }
  return false;
}

/**
 * Extracts natural-language timeframes: "15m", "15 minutes", "1 hour", "4h", "daily", "weekly", etc.
 */
export function extractNaturalTimeframe(text: string, fallbackTf: string): string {
  const exact = text.match(/\b(1m|3m|5m|15m|30m|1h|4h|1d|1w)\b/i);
  if (exact) return exact[1].toLowerCase();

  const lower = text.toLowerCase();
  if (/\b(1\s*min(?:ute)?s?)\b/.test(lower)) return '1m';
  if (/\b(3\s*min(?:ute)?s?)\b/.test(lower)) return '3m';
  if (/\b(5\s*min(?:ute)?s?)\b/.test(lower)) return '5m';
  if (/\b(15\s*min(?:ute)?s?)\b/.test(lower)) return '15m';
  if (/\b(30\s*min(?:ute)?s?)\b/.test(lower)) return '30m';
  if (/\b(1\s*h(?:our|r)?s?|hourly)\b/.test(lower)) return '1h';
  if (/\b(4\s*h(?:our|r)?s?)\b/.test(lower)) return '4h';
  if (/\b(daily|1\s*day)\b/.test(lower)) return '1d';
  if (/\b(weekly|1\s*week)\b/.test(lower)) return '1w';
  return fallbackTf || '15m';
}

export class ConversationMemoryManager {
  private sessions = new Map<string, ConversationMemoryState>();

  getOrCreate(sessionId: string, defaultSymbol = 'XAU/USD', defaultTf = '15m'): ConversationMemoryState {
    const existing = this.sessions.get(sessionId);
    if (existing) return existing;
    const init: ConversationMemoryState = {
      activeSymbol: defaultSymbol,
      activeTimeframe: defaultTf,
      lastIntent: 'NONE',
      lastUpdatedAt: Date.now(),
      recentTopics: []
    };
    this.sessions.set(sessionId, init);
    return init;
  }

  update(sessionId: string, patch: Partial<ConversationMemoryState>): ConversationMemoryState {
    const cur = this.getOrCreate(sessionId);
    const updated: ConversationMemoryState = {
      ...cur,
      ...patch,
      lastUpdatedAt: Date.now()
    };
    this.sessions.set(sessionId, updated);
    return updated;
  }
}

export function parseUserIntent(
  message: string,
  fallbackSymbol: string,
  fallbackTimeframe: string,
  history: ChatTurn[] = [],
  memoryState?: ConversationMemoryState
): ParsedUserIntent {
  const lower = message.toLowerCase().trim();
  const tokens = tokenizeNlu(message);

  // Resolve symbol(s) from message, else conversation memory, else history, else fallback
  const foundSymbols: string[] = [];
  let primaryClass: MarketAssetClass = 'CRYPTO';
  let exchangeHint = 'Auto-Detected';

  const urlMatch = message.match(/https?:\/\/[^\s]+/i);
  if (urlMatch) {
    try {
      const parsed = parseTradingViewInput(urlMatch[0]);
      if (parsed.symbol) foundSymbols.push(parsed.symbol);
    } catch {}
  }

  const tvMatch = message.match(/\b(?:NSE|BSE|OANDA|BINANCE|NASDAQ|NYSE):[A-Z0-9._-]+\b/i);
  if (tvMatch) foundSymbols.push(normalizeSymbolPair(tvMatch[0]));

  const pairMatch = message.match(/\b[A-Z]{2,6}\/[A-Z]{2,6}\b/g);
  if (pairMatch) {
    for (const p of pairMatch) foundSymbols.push(normalizeSymbolPair(p));
  }

  for (const a of UNIVERSAL_ASSETS) {
    if (a.regex.test(message) || (a.fuzzy && hasFuzzyTerm(tokens, a.fuzzy, 1))) {
      if (!foundSymbols.includes(a.symbol)) {
        foundSymbols.push(a.symbol);
        if (foundSymbols.length === 1) {
          primaryClass = a.assetClass;
          exchangeHint = a.exchangeHint;
        }
      }
    }
  }

  // Context carry-over from memoryState or recent history
  if (foundSymbols.length === 0 && memoryState?.activeSymbol) {
    foundSymbols.push(memoryState.activeSymbol);
  }
  if (foundSymbols.length === 0 && history.length > 0) {
    for (let i = history.length - 1; i >= Math.max(0, history.length - 4); i--) {
      const prevTxt = history[i].content || '';
      for (const a of UNIVERSAL_ASSETS) {
        if (a.regex.test(prevTxt)) {
          foundSymbols.push(a.symbol);
          primaryClass = a.assetClass;
          exchangeHint = a.exchangeHint;
          break;
        }
      }
      if (foundSymbols.length > 0) break;
    }
  }
  if (foundSymbols.length === 0) {
    foundSymbols.push(normalizeSymbolPair(fallbackSymbol || 'XAU/USD'));
  }

  const primarySym = foundSymbols[0];
  const matchedMeta = UNIVERSAL_ASSETS.find(a => a.symbol === primarySym);
  if (matchedMeta) {
    primaryClass = matchedMeta.assetClass;
    exchangeHint = matchedMeta.exchangeHint;
  }

  const timeframe = extractNaturalTimeframe(message, memoryState?.activeTimeframe || fallbackTimeframe || '15m');
  const isFnoQuery = /\b(option|options|call|put|strike|expiry|open\s*interest|oi|pcr|put[- ]call|implied\s*vol|iv|futures|chain|greek|delta|theta)\b/i.test(lower);

  const hasExplicitMarketTopic =
    /\b(btc|eth|sol|xau|gold|crude|nifty|banknifty|sensex|finnifty|spy|qqq|aapl|tsla|nvda|eur|usd|gbp|jpy|buy|sell|long|short|trade|trades|signal|analy[sz]e|analysis|price|chart|position|positions|order|orders|risk|pnl|news|macro|agent|agents|council|strategy|backtest|pattern|level|liquidity|option|options|fno|watchlist|scan|equity|balance|drawdown|portfolio)\b/i.test(lower);
  const isGreeting =
    /^(hi|hello|hey|yo|sup|good\s*(morning|afternoon|evening)|how\s*are\s*you)\b[!.?\s]*$/i.test(lower) ||
    (!hasExplicitMarketTopic &&
      /\b(hi|hello|hey|yo|good\s*(morning|afternoon|evening)|how\s*are\s*you|what(?:'?s|\s+is)\s+your\s+(?:job|role|purpose|name)|who\s+are\s+you|what\s+can\s+you\s+do|how\s+can\s+you\s+help|introduce\s+yourself|thanks?|thank\s+you)\b/i.test(lower));
  const askedBestAsset = /\b(best\s*(asset|coin|stock|market|setup|trade)|which\s*(asset|one|market)|top\s*pick|scan\s*(market|markets|watchlist)?|opportunities|strongest\s*market|other\s*(?:assets|markets|coins)|others\s*too|all\s*(?:assets|markets|coins)|what\s+else|talk\s+about\s+others)\b/i.test(lower);
  const askedCompare = /\b(compare|vs|versus|better\s+than)\b/i.test(lower) && foundSymbols.length >= 2;
  const askedBestAgent = /\b(which\s+agent\s+(?:performed|is|was)\s+best|best\s+agent|top\s+agent|agent\s+ranking)\b/i.test(lower);
  const askedAgentsStatus = /\b(six\s*agents|6\s*agents|all\s*agents|what\s+are\s+(?:the\s+)?agents\s+doing|agent\s+votes|council|agent\s*\d)\b/i.test(lower) || askedBestAgent;
  const askedWhyDecision = /\b(why\s+(?:did|is|are)\s+(?:my\s+|the\s+)?(?:\w+\s+)?(?:bot|agent|system|council|strategy)?\s*(?:buy|sell|enter|exit|reject|wait|waiting|hold|trigger|stop)|reject|rejected|last\s+(?:sell|buy)\s+signal|last\s+trade|decision)\b/i.test(lower);
  const askedLearningHistory = /\b(learn|learned|learning|fine[- ]?tun|challenger|champion|experiment|performing\s+poorly|worst\s+agent|agent\s+accuracy)\b/i.test(lower);
  const askedRecentLosses = /\b(last\s+(?:two|three|four|five|\d+)\s+(?:trades|losses)|lose\s+its\s+last|recent\s+loss(?:es)?)\b/i.test(lower);
  const askedSupportedAssets = /\b((?:what|which)\s+(?:are\s+)?(?:the\s+)?(?:assets|markets|symbols|coins|stocks|pairs|watchlist)\b|supported\s+(?:assets|markets|symbols)|watchlist)\b/i.test(lower) || (hasFuzzyTerm(tokens, ['asset', 'assets', 'market', 'markets', 'symbol', 'symbols', 'watchlist'], 1) && hasFuzzyTerm(tokens, ['what', 'which', 'list', 'available', 'support', 'supported', 'analyze', 'analyse', 'amaylse'], 2));
  const askedWhyLosing = /\b(losing\s+money|why\s+(?:are\s+)?we\s+losing|drawdown|bad\s+performance|win\s+rate|profit\s+factor)\b/i.test(lower) || askedRecentLosses;
  const askedStrategyExpectancy = /\b(expectancy|which\s+strategy|best\s+strategy|arena|backtest)\b/i.test(lower);
  const askedOpenPositions = /\b(open\s*positions?|current(?:ly)?\s*open|what\s+(?:are\s+)?(?:the\s+)?positions?|active\s+positions?|my\s+positions?)\b/i.test(lower) || hasFuzzyTerm(tokens, ['position', 'positions'], 1);
  const askedPendingOrders = /\b(pending\s*orders?|open\s*orders?|limit\s*orders?|unfilled\s*orders?)\b/i.test(lower) || (hasFuzzyTerm(tokens, ['order', 'orders'], 1) && !askedWhyDecision);
  const askedRiskExposure = /\b(how\s+much\s+(?:money\s+)?(?:am\s+i|are\s+we)\s+(?:currently\s+)?risking|portfolio\s+exposure|risk\s+exposure|portfolio\s+heat|current\s+risk)\b/i.test(lower);
  const askedDailyReport = /\b(today(?:'s)?\s*(?:trading|session|trades|report|pnl|summary)|what\s+happened\s+(?:in\s+)?today)\b/i.test(lower);
  const askedDataHealth = /\b((?:market\s+)?data\s*(?:feeds?)?\s*(?:live|stale|delayed|working|fresh)|feeds?\s+live|is\s+(?:my\s+)?data\s+delayed)\b/i.test(lower);
  const askedPortfolio = /\b(portfolio|exposure|position|positions|equity|balance|cash|heat|risk\s*status|drawdown)\b/i.test(lower) || hasFuzzyTerm(tokens, ['portfolio', 'exposure', 'equity', 'balance', 'drawdown'], 1) || askedOpenPositions || askedPendingOrders || askedRiskExposure;
  const askedLiquidity = hasFuzzyTerm(tokens, ['liquidity', 'sweep', 'sweeps', 'ssl', 'bsl', 'pdh', 'pdl', 'stophunt'], 1);
  const askedLevels = hasFuzzyTerm(tokens, ['level', 'levels', 'support', 'resistance', 'target', 'sl', 'tp', 'stop', 'entry', 'vwap', 'poc', 'vah', 'val'], 1);
  const askedPatterns = hasFuzzyTerm(tokens, ['pattern', 'patterns', 'fvg', 'imbalance', 'orderblock', 'bos', 'choch', 'candle', 'candlestick', 'divergence', 'chart'], 1);
  const askedMtf = /\b(mtf|multi[- ]?timeframe|higher\s*timeframe|htf|4h|1h|1d|trends?\s+aligned|aligned)\b/i.test(lower);
  const askedNews = hasFuzzyTerm(tokens, ['news', 'macro', 'fed', 'cpi', 'inflation', 'rbi', 'rate', 'gdp', 'earnings', 'fundamental', 'fomc'], 1);
  const askedPriceAction = /\b(falling|dropping|dumping|pumping|rising|rally|crash|moving|why\s+\w+\s+(?:falling|down|up|rising)|price\s*action|momentum)\b/i.test(lower) && !askedDailyReport;
  const askedFullAnalysis = /\b(analy[sz]e|analysis|research|overview|outlook|report|view\s+on|how\s+is|check)\b/i.test(lower) && !askedDailyReport && !askedOpenPositions && !askedPendingOrders && !askedDataHealth || (askedPriceAction && !askedWhyDecision);
  const isSimpleMode = /\b(simple|short|brief|tldr|quick|eli5|beginner)\b/i.test(lower);

  const riskMatch = lower.match(/(\d+(?:\.\d+)?)\s*%\s*(?:risk|per\s*trade)?/);
  const capMatch = lower.match(/\$\s*(\d+(?:,\d{3})*(?:\.\d+)?)/);

  return {
    rawMessage: message,
    normalizedTokens: tokens,
    primaryAsset: {
      symbol: primarySym,
      assetClass: isFnoQuery ? 'FNO' : primaryClass,
      exchangeHint,
      isFnoQuery
    },
    symbols: foundSymbols.slice(0, 3),
    timeframe,
    isGreeting,
    isSimpleMode,
    askedFullAnalysis,
    askedBestAsset,
    askedCompare,
    askedAgentsStatus,
    askedWhyDecision,
    askedLearningHistory,
    askedWhyLosing,
    askedStrategyExpectancy,
    askedPortfolio,
    askedOpenPositions,
    askedPendingOrders,
    askedRiskExposure,
    askedDailyReport,
    askedDataHealth,
    askedBestAgent,
    askedRecentLosses,
    askedSupportedAssets,
    askedLiquidity,
    askedLevels,
    askedPatterns,
    askedMtf,
    askedNews,
    askedPriceAction,
    askedFno: isFnoQuery,
    askedConceptOnly: /^(what\s+is|explain|define|how\s+does)\b/i.test(lower) && !askedFullAnalysis && !askedLiquidity && !askedLevels && !askedAgentsStatus && !askedWhyDecision,
    customRiskPct: riskMatch ? Number(riskMatch[1]) : null,
    customCapitalUsd: capMatch ? Number(capMatch[1].replace(/,/g, '')) : null
  };
}
