import { Candle } from '../types';

export type DataFreshness = 'REALTIME' | 'DELAYED' | 'EOD' | 'HISTORICAL' | 'UNAVAILABLE';

export type DataSourceName =
  | 'NSE_OFFICIAL'
  | 'BSE_OFFICIAL'
  | 'YAHOO_FINANCE'
  | 'BROKER_API'
  | 'RSS_OFFICIAL'
  | 'COMPUTED'
  | 'UNAVAILABLE';

export interface DataAttribution {
  source: DataSourceName;
  freshness: DataFreshness;
  fetchedAt: number;
  marketTimestamp?: number;
  confidence: number; // 0..100
  isStale: boolean;
  staleReason?: string;
}

export type IndexCategory = 'BROAD' | 'SECTORAL' | 'THEMATIC' | 'BSE' | 'VOLATILITY';

export interface IndianIndexDefinition {
  id: string;
  name: string;
  nseName?: string;
  exchange: 'NSE' | 'BSE';
  category: IndexCategory;
  yahooTicker: string;
  tvSymbol: string;
  sectorKey?: string;
  isCore?: boolean;
  active: boolean;
}

export interface IndexQuote {
  id: string;
  name: string;
  exchange: 'NSE' | 'BSE';
  category: IndexCategory;
  tvSymbol: string;
  value: number | null;
  change: number | null;
  changePercent: number | null;
  open: number | null;
  previousClose: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  week52High: number | null;
  week52Low: number | null;
  volume: number | null;
  advances?: number | null;
  declines?: number | null;
  unchanged?: number | null;
  pe?: number | null;
  pb?: number | null;
  divYield?: number | null;
  attribution: DataAttribution;
}

export interface ConstituentDefinition {
  symbol: string;       // e.g. HDFCBANK
  nseTicker: string;    // e.g. HDFCBANK.NS
  bseTicker?: string;   // e.g. HDFCBANK.BO
  name: string;
  sector: string;
  industry: string;
  niftyWeight: number;       // % weight in NIFTY 50 (0 if not in NIFTY 50)
  bankNiftyWeight?: number;  // % weight in BANK NIFTY
  finniftyWeight?: number;   // % weight in FINNIFTY
  sensexWeight?: number;     // % weight in SENSEX
  isPsuBank?: boolean;
  isPrivateBank?: boolean;
}

export interface ConstituentTechnicals {
  vwap: number | null;
  rsi14: number | null;
  macd: number | null;
  macdSignal: number | null;
  macdHistogram: number | null;
  ema9: number | null;
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  adx14: number | null;
  atr14: number | null;
  support: number | null;
  resistance: number | null;
  intradayTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  dailyTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  weeklyTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

export interface ConstituentSnapshot {
  symbol: string;
  name: string;
  sector: string;
  exchange: 'NSE' | 'BSE';
  price: number | null;
  change: number | null;
  changePercent: number | null;
  open: number | null;
  previousClose: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  week52High: number | null;
  week52Low: number | null;
  volume: number | null;
  avgVolume20d: number | null;
  relativeVolume: number | null;
  marketCapCr: number | null;
  freeFloatMarketCapCr: number | null;
  indexWeight: number;
  dailyContributionPct: number; // approximate index % point contribution
  dailyContributionPts: number | null; // approximate index points contributed
  institutionalOwnershipPct: number | null;
  latestResultsSummary: string | null;
  technicals: ConstituentTechnicals;
  attribution: DataAttribution;
}

export interface ContributionItem {
  symbol: string;
  name: string;
  sector: string;
  weight: number;
  stockChangePercent: number;
  contributionPercentPoints: number;
  contributionPoints: number | null;
  price: number | null;
}

export interface IndexContributionReport {
  indexId: string;
  indexName: string;
  indexValue: number | null;
  indexChangePercent: number | null;
  totalComputedContributionPct: number;
  positiveContributionPct: number;
  negativeContributionPct: number;
  topPositive: ContributionItem[];
  topNegative: ContributionItem[];
  allContributors: ContributionItem[];
  sectorBreakdown: Array<{
    sector: string;
    weight: number;
    contributionPct: number;
    avgStockMovePct: number;
    stockCount: number;
  }>;
  driverClassification:
    | 'BROAD_PARTICIPATION'
    | 'HEAVYWEIGHT_LED'
    | 'BANKING_LED'
    | 'IT_LED'
    | 'ENERGY_LED'
    | 'SECTOR_MOMENTUM'
    | 'MIXED_CHOP';
  driverExplanation: string;
  attribution: DataAttribution;
}

export type SectorClassification =
  | 'STRONG_BULLISH'
  | 'BULLISH'
  | 'NEUTRAL'
  | 'BEARISH'
  | 'STRONG_BEARISH';

export interface SectorRotationItem {
  indexId: string;
  sectorName: string;
  value: number | null;
  dayChangePct: number | null;
  weekChangePct: number | null;
  monthChangePct: number | null;
  rsVsNifty1d: number | null;
  rsVsNifty1w: number | null;
  rsVsNifty1m: number | null;
  relativeVolume: number | null;
  momentumScore: number; // -100 to +100
  classification: SectorClassification;
  breakoutState: 'BREAKOUT' | 'BREAKDOWN' | 'CONSOLIDATION' | 'NONE';
  accumulationSignal: 'ACCUMULATION' | 'DISTRIBUTION' | 'NEUTRAL';
  attribution: DataAttribution;
}

export interface SectorRotationReport {
  updatedAt: number;
  strongestToday: SectorRotationItem | null;
  weakestToday: SectorRotationItem | null;
  strongestWeek: SectorRotationItem | null;
  strongestMonth: SectorRotationItem | null;
  sectors: SectorRotationItem[];
  rotationFlows: Array<{
    fromSector: string;
    toSector: string;
    strengthSpreadPct: number;
    rationale: string;
  }>;
  attribution: DataAttribution;
}

export interface BankingIntelligenceReport {
  updatedAt: number;
  indices: {
    bankNifty: IndexQuote | null;
    finNifty: IndexQuote | null;
    psuBank: IndexQuote | null;
    privateBank: IndexQuote | null;
    bankex: IndexQuote | null;
  };
  banks: Array<{
    symbol: string;
    name: string;
    group: 'PRIVATE' | 'PSU' | 'SFB';
    price: number | null;
    changePercent: number | null;
    bankNiftyWeight: number;
    contributionPct: number;
    relativeVolume: number | null;
    rsi14: number | null;
    trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    breakoutState: 'BREAKOUT' | 'BREAKDOWN' | 'NONE';
  }>;
  privateVsPsu: {
    privateAvgChangePct: number | null;
    psuAvgChangePct: number | null;
    leader: 'PRIVATE_BANKS' | 'PSU_BANKS' | 'BALANCED';
    spreadPct: number | null;
  };
  breadth: {
    advances: number;
    declines: number;
    unchanged: number;
    adRatio: number | null;
  };
  correlationWithNifty: number | null;
  relativeStrengthVsNiftyPct: number | null;
  attribution: DataAttribution;
}

export interface MarketBreadthReport {
  updatedAt: number;
  universeName: string;
  totalTracked: number;
  advances: number;
  declines: number;
  unchanged: number;
  advanceDeclineRatio: number | null;
  advancePct: number;
  pctAboveEma20: number | null;
  pctAboveEma50: number | null;
  pctAboveEma200: number | null;
  new52WeekHighs: number;
  new52WeekLows: number;
  gapUpCount: number;
  gapDownCount: number;
  bullishSectors: number;
  bearishSectors: number;
  neutralSectors: number;
  niftyChangePct: number | null;
  divergenceDetected: boolean;
  divergenceType: 'BEARISH_BREADTH_DIVERGENCE' | 'BULLISH_BREADTH_DIVERGENCE' | 'NONE';
  divergenceExplanation: string;
  attribution: DataAttribution;
}

export interface InstitutionalActivityReport {
  updatedAt: number;
  fiiDiiCash: {
    available: boolean;
    date: string | null;
    fiiBuyCr: number | null;
    fiiSellCr: number | null;
    fiiNetCr: number | null;
    diiBuyCr: number | null;
    diiSellCr: number | null;
    diiNetCr: number | null;
    attribution: DataAttribution;
  };
  derivativesPositioning: {
    available: boolean;
    note: string;
    indexFuturesNetOi: number | null;
    stockFuturesNetOi: number | null;
    optionsNetOi: number | null;
    attribution: DataAttribution;
  };
  largeDeals: Array<{
    symbol: string;
    dealType: 'BULK' | 'BLOCK';
    clientName: string;
    side: 'BUY' | 'SELL' | 'UNKNOWN';
    quantity: number | null;
    price: number | null;
    date: string;
  }>;
  deliveryMetrics: Array<{
    symbol: string;
    deliveryPct: number | null;
    tradedQty: number | null;
    deliverableQty: number | null;
    attribution: DataAttribution;
  }>;
  insiderPromoterActivity: {
    available: boolean;
    items: Array<{
      symbol: string;
      person: string;
      category: string;
      transactionType: string;
      valueCr: number | null;
      date: string;
    }>;
    attribution: DataAttribution;
  };
  missingDataNotes: string[];
}

export type OptionFlowClassification =
  | 'CALL_WRITING'
  | 'PUT_WRITING'
  | 'LONG_BUILDUP'
  | 'SHORT_BUILDUP'
  | 'SHORT_COVERING'
  | 'LONG_UNWINDING'
  | 'NEUTRAL';

export interface OptionStrikeRow {
  strike: number;
  callOi: number | null;
  callChangeInOi: number | null;
  callVolume: number | null;
  callIv: number | null;
  callLtp: number | null;
  callDelta: number | null;
  callGamma: number | null;
  callTheta: number | null;
  callVega: number | null;
  callAction?: OptionFlowClassification;
  putOi: number | null;
  putChangeInOi: number | null;
  putVolume: number | null;
  putIv: number | null;
  putLtp: number | null;
  putDelta: number | null;
  putGamma: number | null;
  putTheta: number | null;
  putVega: number | null;
  putAction?: OptionFlowClassification;
  moneyness: 'ITM_CALL' | 'ATM' | 'ITM_PUT';
}

export interface DerivativesIntelligenceReport {
  symbol: string;
  spotPrice: number | null;
  available: boolean;
  unavailableReason?: string;
  expiryDates: string[];
  selectedExpiry: string | null;
  pcrOi: number | null;
  pcrVolume: number | null;
  maxPainStrike: number | null;
  atmStrike: number | null;
  atmIv: number | null;
  ivPercentile: number | null;
  totalCallOi: number | null;
  totalPutOi: number | null;
  supportZones: Array<{ strike: number; putOi: number; reason: string }>;
  resistanceZones: Array<{ strike: number; callOi: number; reason: string }>;
  unusualActivity: Array<{ strike: number; side: 'CE' | 'PE'; changeInOi: number; oi: number; note: string }>;
  positioningFlows?: {
    callWritingStrikes: number;
    putWritingStrikes: number;
    shortCoveringStrikes: number;
    longUnwindingStrikes: number;
    longBuildupStrikes: number;
    shortBuildupStrikes: number;
    dominantFlow: string;
    expiryContext: string;
    oiContextNote: string;
  };
  futures: {
    price: number | null;
    premiumDiscount: number | null;
    premiumDiscountPct: number | null;
    oi: number | null;
    oiChange: number | null;
    buildupState: 'LONG_BUILDUP' | 'SHORT_BUILDUP' | 'SHORT_COVERING' | 'LONG_UNWINDING' | 'UNAVAILABLE';
  };
  strikes: OptionStrikeRow[];
  disclaimer: string;
  attribution: DataAttribution;
}

export interface GlobalMarketItem {
  symbol: string;
  name: string;
  region: 'US' | 'ASIA' | 'EUROPE' | 'COMMODITIES' | 'CURRENCIES' | 'BONDS' | 'VOLATILITY';
  price: number | null;
  changePercent: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  correlationWithNifty: number | null;
  correlationWithSensex: number | null;
  attribution: DataAttribution;
}

export interface GlobalMarketsReport {
  updatedAt: number;
  items: GlobalMarketItem[];
  overnightRiskLevel: 'LOW' | 'MODERATE' | 'ELEVATED' | 'HIGH';
  globalSentimentScore: number; // -100 to +100
  summary: string;
  attribution: DataAttribution;
}

export interface EconomicNewsItem {
  id: string;
  title: string;
  source: string;
  url: string;
  publishedAt: number;
  publishedIso: string;
  category: 'RBI_MONETARY' | 'MACRO_DATA' | 'FISCAL_BUDGET' | 'CORPORATE_RESULTS' | 'REGULATORY_CIRCULAR' | 'MARKET_NEWS';
  verificationStatus: 'VERIFIED_OFFICIAL' | 'VERIFIED_NEWS' | 'OPINION_ANALYSIS';
  impactLevel: 'HIGH' | 'MEDIUM' | 'LOW';
  sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  affectedSymbols: string[];
}

export interface EconomicCalendarReport {
  updatedAt: number;
  upcomingAndRecentEvents: Array<{
    event: string;
    category: string;
    importance: 'HIGH' | 'MEDIUM' | 'LOW';
    scheduleNote: string;
    lastValue?: string;
    source: string;
  }>;
  newsItems: EconomicNewsItem[];
  rbiAndRegulatoryUpdates: EconomicNewsItem[];
  corporateUpdates: EconomicNewsItem[];
  attribution: DataAttribution;
}

export interface IndianTechnicalAnalysisReport {
  symbol: string;
  timeframe: string;
  candleCount: number;
  lastPrice: number;
  trend: {
    ema9: number | null;
    ema20: number | null;
    ema50: number | null;
    ema100: number | null;
    ema200: number | null;
    sma20: number | null;
    vwap: number | null;
    alignment: 'BULLISH_STACK' | 'BEARISH_STACK' | 'MIXED';
  };
  momentum: {
    rsi14: number | null;
    macd: number | null;
    macdSignal: number | null;
    macdHistogram: number | null;
    stochK: number | null;
    stochD: number | null;
    adx14: number | null;
    roc12: number | null;
  };
  volume: {
    currentVolume: number;
    relativeVolume: number | null;
    obv: number | null;
    obvTrend: 'RISING' | 'FALLING' | 'FLAT';
    poc: number | null;
    vah: number | null;
    val: number | null;
  };
  priceAction: {
    supportLevels: number[];
    resistanceLevels: number[];
    marketStructure: 'UPTREND_HH_HL' | 'DOWNTREND_LH_LL' | 'RANGING';
    lastEvent: 'BOS_BULLISH' | 'BOS_BEARISH' | 'CHOCH_BULLISH' | 'CHOCH_BEARISH' | 'NONE';
    breakoutState: 'BREAKOUT' | 'BREAKDOWN' | 'NONE';
    liquiditySweep: 'SSL_SWEPT' | 'BSL_SWEPT' | 'NONE';
    activeFvgCount: number;
    activeOrderBlockCount: number;
  };
  candles: Candle[];
  attribution: DataAttribution;
}

export type IndianMarketRegimeLabel =
  | 'STRONG_BULLISH_TREND'
  | 'WEAK_BULLISH_TREND'
  | 'SIDEWAYS_CONSOLIDATION'
  | 'WEAK_BEARISH_TREND'
  | 'STRONG_BEARISH_TREND'
  | 'HIGH_VOLATILITY_ENVIRONMENT'
  | 'LOW_VOLATILITY_ENVIRONMENT'
  | 'BREAKOUT_ENVIRONMENT'
  | 'REVERSAL_ENVIRONMENT';

export interface IndianMarketRegimeReport {
  updatedAt: number;
  primaryRegime: IndianMarketRegimeLabel;
  secondaryFlags: IndianMarketRegimeLabel[];
  confidence: number; // 0..100
  niftyTrend: string;
  bankNiftyTrend: string;
  indiaVix: number | null;
  breadthAdvancePct: number | null;
  leadingSector: string | null;
  globalSentimentScore: number | null;
  reasons: string[];
  attribution: DataAttribution;
}

export interface IndianMarketAlert {
  id: string;
  timestamp: number;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  type:
    | 'INDEX_BREAKOUT'
    | 'INDEX_BREAKDOWN'
    | 'VOLUME_EXPANSION'
    | 'UNUSUAL_CONSTITUENT'
    | 'HEAVYWEIGHT_REVERSAL'
    | 'SECTOR_ROTATION'
    | 'OI_SURGE'
    | 'VOLATILITY_SPIKE'
    | 'BREADTH_DIVERGENCE'
    | 'ECONOMIC_EVENT';
  symbol: string;
  title: string;
  whyItMatters: string;
  supportingValue: string;
  attribution: DataAttribution;
}

export interface AiIntelligenceAnswer {
  question: string;
  observation: string;
  supportingData: Array<{ label: string; value: string; source: string }>;
  reasoning: string[];
  confidenceLevel: number; // 0..100
  timestamp: number;
  dataSources: string[];
  invalidationCriteria: string;
  missingInformation: string[];
}

export interface AgentIntelligenceContext {
  generatedAt: number;
  marketSessionOpen: boolean;
  sessionReason: string;
  niftyTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  bankNiftyConfirmation: boolean;
  topContributors: ContributionItem[];
  bankingStrength: 'STRONG' | 'NEUTRAL' | 'WEAK';
  itStrength: 'STRONG' | 'NEUTRAL' | 'WEAK';
  breadth: {
    advanceDeclineRatio: number | null;
    advancePct: number;
    divergenceDetected: boolean;
  };
  indiaVix: number | null;
  derivativesSummary: {
    available: boolean;
    pcrOi: number | null;
    maxPain: number | null;
    futuresBuildup: string;
  };
  regime: IndianMarketRegimeLabel;
  regimeConfidence: number;
  relevantNewsCount: number;
  highImpactNews: string[];
  dataConfidence: number;
  riskWarnings: string[];
  staleDataBlocked: boolean;
}

// ============================================================================
// NIFTY 50 Constituents Intelligence Engine — Production Contracts
// ============================================================================

export type SourceType = 'VERIFIED_EXCHANGE' | 'DELAYED_PUBLIC' | 'DERIVED_ESTIMATE';

export function resolveSourceType(source: DataSourceName, freshness: DataFreshness): SourceType {
  if (source === 'NSE_OFFICIAL' || source === 'BSE_OFFICIAL' || source === 'BROKER_API') {
    return freshness === 'REALTIME' || freshness === 'EOD' ? 'VERIFIED_EXCHANGE' : 'DELAYED_PUBLIC';
  }
  if (source === 'COMPUTED') return 'DERIVED_ESTIMATE';
  return 'DELAYED_PUBLIC';
}

export type NiftyTimeframe = '1m' | '3m' | '5m' | '15m' | '30m' | '1h' | '1d';

export interface UniverseRevision {
  effectiveDate: string; // YYYY-MM-DD
  action: 'ADD' | 'REMOVE' | 'WEIGHT_REVISION';
  symbol: string;
  name?: string;
  sector?: string;
  previousWeight?: number;
  newWeight: number;
  reason?: string;
}

export interface TimeframeFeatures {
  timeframe: NiftyTimeframe;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  vwap: number | null;
  atr14: number | null;
  rsi14: number | null;
  adx14: number | null;
  rvol: number | null;
  ema9: number | null;
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  timestamp: number;
  is_stale: boolean;
}

export interface ConstituentMtfFeatureSet {
  symbol: string;
  name: string;
  sector: string;
  weight: number;
  lastPrice: number;
  prevClose: number;
  changePercent: number;
  dayHigh: number;
  dayLow: number;
  volume: number;
  rvol: number | null;
  intradayVwap: number | null;
  timeframes: Partial<Record<NiftyTimeframe, TimeframeFeatures>>;
  timestamp: number;
  is_stale: boolean;
  staleReason?: string;
  source_type: SourceType;
}

export type BreadthRegime5 =
  | 'Strong Bullish Breadth'
  | 'Moderate Bullish Breadth'
  | 'Neutral/Mixed Breadth'
  | 'Moderate Bearish Breadth'
  | 'Strong Bearish Breadth';

export interface SectorBreadthRow {
  sector: string;
  advances: number;
  declines: number;
  unchanged: number;
  adRatio: number | null;
  avgChangePct: number;
  weightSum: number;
}

export interface EnhancedBreadthMetrics {
  updatedAt: number;
  totalTracked: number;
  advances: number;
  declines: number;
  unchanged: number;
  adRatio: number | null;
  advancePct: number;
  pctAboveVwap: number | null;
  pctAboveEma9: number | null;
  pctAboveEma20: number | null;
  pctAboveEma50: number | null;
  pctAboveEma200: number | null;
  newIntradayHighs: number;
  newIntradayLows: number;
  rvolLeaders: Array<{ symbol: string; rvol: number; changePercent: number; sector: string }>;
  topPerformers: Array<{ symbol: string; changePercent: number; sector: string; weight: number }>;
  bottomPerformers: Array<{ symbol: string; changePercent: number; sector: string; weight: number }>;
  sectorBreadth: SectorBreadthRow[];
  breadthStrengthScore: number; // 0..100
  breadthRegime: BreadthRegime5;
  is_stale: boolean;
  source_type: SourceType;
}

export interface EnhancedContributionItem {
  symbol: string;
  name: string;
  sector: string;
  index_weight: number;
  change_percent: number;
  estimated_index_points: number;
  contribution_pct_points: number;
  share_of_move_pct: number;
  relative_strength: number;
  volume_expansion: number | null;
  maskingSignal: 'MASKING_WEAKNESS' | 'MASKING_STRENGTH' | 'NONE';
  price: number | null;
}

export interface EnhancedContributionReport {
  updatedAt: number;
  indexValue: number | null;
  indexChangePercent: number | null;
  totalEstimatedPoints: number;
  positivePoints: number;
  negativePoints: number;
  top5Positive: EnhancedContributionItem[];
  top5Negative: EnhancedContributionItem[];
  allContributors: EnhancedContributionItem[];
  maskingStocks: EnhancedContributionItem[];
  heavyweightConcentrationRisk: {
    detected: boolean;
    top3SharePct: number;
    top5SharePct: number;
    thresholdPct: number;
    explanation: string;
  };
  is_stale: boolean;
  source_type: SourceType;
}

export type DivergenceCode = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';

export interface DivergenceAlert {
  id: string;
  type: DivergenceCode;
  name: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  confidence: number; // 0..100
  evidence: string[];
  timestamp: number;
}

export interface TaggedMetric<T> {
  value: T;
  source_type: SourceType;
  as_of_timestamp: number;
  is_stale: boolean;
  note?: string;
}

export type ConfirmationSignalType = 'FVG' | 'IFVG' | 'LIQUIDITY_SWEEP' | 'BOS' | 'CHOCH' | 'BREAKOUT' | 'GENERAL';

export interface ConfirmationAssessment {
  signalType: ConfirmationSignalType;
  direction: 'LONG' | 'SHORT';
  bullish_score: number; // 0..100
  bearish_score: number; // 0..100
  market_regime: BreadthRegime5;
  breadth_score: number; // 0..100
  supporting_stocks: string[];
  opposing_stocks: string[];
  confidence: number; // 0..100
  counter_regime: boolean;
  headwind_penalty: number;
  allowed: boolean;
  evidence: string[];
  timestamp: number;
  is_stale: boolean;
}

export interface NiftyIntelligenceSnapshot {
  snapshotId: string;
  timestamp: number;
  is_stale: boolean;
  staleReason?: string;
  niftyLevel: number | null;
  niftyChangePct: number | null;
  indiaVix: number | null;
  breadth: EnhancedBreadthMetrics;
  contribution: EnhancedContributionReport;
  divergences: DivergenceAlert[];
  sectorLeaders: Array<{ sector: string; changePct: number | null; rsVsNifty: number | null; momentumScore: number }>;
  relativeStrengthLeaders: Array<{ symbol: string; rsVsNifty: number; changePercent: number; rvol: number | null }>;
  relativeStrengthLaggards: Array<{ symbol: string; rsVsNifty: number; changePercent: number; rvol: number | null }>;
  institutionalContext: {
    fiiNetCr: TaggedMetric<number | null>;
    diiNetCr: TaggedMetric<number | null>;
    pcrOi: TaggedMetric<number | null>;
    indiaVix: TaggedMetric<number | null>;
    futuresBuildup: TaggedMetric<string>;
    largeDealsCount: number;
  };
  narrativeSummary: string;
  workerTimingsMs: Record<string, number>;
}
