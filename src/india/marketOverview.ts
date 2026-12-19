import { getMarketSessionStatus } from '../intelligence/marketRegime';
import { CORE_OVERVIEW_INDEX_IDS, getIndexById, getNifty50Constituents } from './catalog';
import { indianDataService, mapWithConcurrency } from './dataService';
import { DataAttribution, IndianIndexDefinition, IndexQuote } from './types';

export interface IndianMarketOverviewReport {
  updatedAt: number;
  nseSession: ReturnType<typeof getMarketSessionStatus>;
  bseSession: ReturnType<typeof getMarketSessionStatus>;
  coreIndices: IndexQuote[];
  breadthSummary: {
    universe: string;
    advances: number;
    declines: number;
    unchanged: number;
    adRatio: number | null;
    new52WeekHighs: number;
    new52WeekLows: number;
    gapUps: number;
    gapDowns: number;
  };
  marketTrend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  volatilityCondition: {
    indiaVix: number | null;
    regime: 'LOW_VOLATILITY' | 'NORMAL_VOLATILITY' | 'ELEVATED_VOLATILITY' | 'HIGH_VOLATILITY' | 'UNKNOWN';
    description: string;
  };
  brokerProviders: ReturnType<typeof indianDataService.getBrokerProvidersStatus>;
  activeFeeds: Array<{ name: string; status: string; detail: string }>;
  attribution: DataAttribution;
}

let cachedBreadthSummary: {
  expiresAt: number;
  data: IndianMarketOverviewReport['breadthSummary'];
} | null = null;

async function computeBreadthSummaryCached(): Promise<IndianMarketOverviewReport['breadthSummary']> {
  if (cachedBreadthSummary && cachedBreadthSummary.expiresAt > Date.now()) {
    return cachedBreadthSummary.data;
  }

  // Fast 1-shot NIFTY 50 breadth via Moneycontrol marketmap (~350ms)
  const mcSnap = await indianDataService.fetchMoneycontrolNifty50Snapshot();
  if (mcSnap && mcSnap.length >= 25) {
    let advances = 0;
    let declines = 0;
    let unchanged = 0;
    for (const row of mcSnap) {
      if (row.changePercent > 0.05) advances++;
      else if (row.changePercent < -0.05) declines++;
      else unchanged++;
    }
    const data: IndianMarketOverviewReport['breadthSummary'] = {
      universe: 'NIFTY 50 Constituents (Live)',
      advances,
      declines,
      unchanged,
      adRatio: declines > 0 ? Number((advances / declines).toFixed(2)) : advances > 0 ? advances : null,
      new52WeekHighs: 0,
      new52WeekLows: 0,
      gapUps: 0,
      gapDowns: 0
    };
    cachedBreadthSummary = { expiresAt: Date.now() + 20_000, data };
    return data;
  }

  const nifty50 = getNifty50Constituents();
  const stockQuotes = await mapWithConcurrency(nifty50, 16, c => indianDataService.fetchNormalizedQuote(c.nseTicker));

  let advances = 0;
  let declines = 0;
  let unchanged = 0;
  let new52WeekHighs = 0;
  let new52WeekLows = 0;
  let gapUps = 0;
  let gapDowns = 0;

  for (const q of stockQuotes) {
    if (q.price == null) continue;
    if ((q.changePercent ?? 0) > 0.05) advances++;
    else if ((q.changePercent ?? 0) < -0.05) declines++;
    else unchanged++;

    if (q.week52High != null && q.dayHigh != null && q.dayHigh >= q.week52High * 0.999) {
      new52WeekHighs++;
    }
    if (q.week52Low != null && q.dayLow != null && q.dayLow <= q.week52Low * 1.001) {
      new52WeekLows++;
    }
    if (q.open != null && q.previousClose != null && q.previousClose > 0) {
      const gapPct = ((q.open - q.previousClose) / q.previousClose) * 100;
      if (gapPct >= 0.35) gapUps++;
      else if (gapPct <= -0.35) gapDowns++;
    }
  }

  const data: IndianMarketOverviewReport['breadthSummary'] = {
    universe: 'NIFTY 50 Constituents',
    advances,
    declines,
    unchanged,
    adRatio: declines > 0 ? Number((advances / declines).toFixed(2)) : advances > 0 ? advances : null,
    new52WeekHighs,
    new52WeekLows,
    gapUps,
    gapDowns
  };
  cachedBreadthSummary = { expiresAt: Date.now() + 30_000, data };
  return data;
}

export async function buildIndianMarketOverview(): Promise<IndianMarketOverviewReport> {
  const now = Date.now();
  const nseSession = getMarketSessionStatus('NIFTY50', now);
  const bseSession = getMarketSessionStatus('SENSEX', now);

  const coreDefs = CORE_OVERVIEW_INDEX_IDS
    .map(id => getIndexById(id))
    .filter((d): d is IndianIndexDefinition => Boolean(d));

  const [batch, breadthSummary] = await Promise.all([
    indianDataService.fetchIndexQuotesBatch(coreDefs),
    computeBreadthSummaryCached()
  ]);
  const coreIndices: IndexQuote[] = batch.map(({ def, quote, nseExtra }) => ({
    id: def.id,
    name: def.name,
    exchange: def.exchange,
    category: def.category,
    tvSymbol: def.tvSymbol,
    value: quote.price,
    change: quote.change,
    changePercent: quote.changePercent,
    open: quote.open,
    previousClose: quote.previousClose,
    dayHigh: quote.dayHigh,
    dayLow: quote.dayLow,
    week52High: quote.week52High,
    week52Low: quote.week52Low,
    volume: quote.volume,
    advances: nseExtra?.advances != null ? Number(nseExtra.advances) : null,
    declines: nseExtra?.declines != null ? Number(nseExtra.declines) : null,
    unchanged: nseExtra?.unchanged != null ? Number(nseExtra.unchanged) : null,
    pe: nseExtra?.pe != null ? Number(nseExtra.pe) : null,
    pb: nseExtra?.pb != null ? Number(nseExtra.pb) : null,
    divYield: nseExtra?.dy != null ? Number(nseExtra.dy) : null,
    attribution: quote.attribution
  }));

  const { advances, declines } = breadthSummary;

  const nifty = coreIndices.find(i => i.id === 'NIFTY50');
  const bankNifty = coreIndices.find(i => i.id === 'BANKNIFTY');
  const vix = coreIndices.find(i => i.id === 'INDIAVIX');

  const niftyPct = nifty?.changePercent ?? 0;
  const bnPct = bankNifty?.changePercent ?? 0;
  const marketTrend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' =
    niftyPct > 0.25 && (bnPct >= 0 || advances > declines)
      ? 'BULLISH'
      : niftyPct < -0.25 && (bnPct <= 0 || declines > advances)
        ? 'BEARISH'
        : 'SIDEWAYS';

  const vixVal = vix?.value ?? null;
  let vixRegime: IndianMarketOverviewReport['volatilityCondition']['regime'] = 'UNKNOWN';
  let vixDesc = 'INDIA VIX data unavailable.';
  if (vixVal != null) {
    if (vixVal < 13) {
      vixRegime = 'LOW_VOLATILITY';
      vixDesc = `INDIA VIX at ${vixVal.toFixed(2)} indicates low implied volatility and calm option pricing.`;
    } else if (vixVal < 18) {
      vixRegime = 'NORMAL_VOLATILITY';
      vixDesc = `INDIA VIX at ${vixVal.toFixed(2)} reflects normal institutional hedging and balanced intraday swings.`;
    } else if (vixVal < 24) {
      vixRegime = 'ELEVATED_VOLATILITY';
      vixDesc = `INDIA VIX at ${vixVal.toFixed(2)} signals elevated volatility; wider stops and caution on breakouts.`;
    } else {
      vixRegime = 'HIGH_VOLATILITY';
      vixDesc = `INDIA VIX at ${vixVal.toFixed(2)} indicates high fear / event-risk regime with sharp two-way moves.`;
    }
  }

  return {
    updatedAt: now,
    nseSession,
    bseSession,
    coreIndices,
    breadthSummary,
    marketTrend,
    volatilityCondition: {
      indiaVix: vixVal,
      regime: vixRegime,
      description: vixDesc
    },
    brokerProviders: indianDataService.getBrokerProvidersStatus(),
    activeFeeds: [
      {
        name: 'Yahoo Finance 1m Intraday Feed',
        status: nifty?.value != null ? 'CONNECTED' : 'DEGRADED',
        detail: nseSession.isOpen ? '1m live polling (2.5s TTL)' : 'EOD / After-hours quotes'
      },
      {
        name: 'NSE Official Public API',
        status: nifty?.attribution.source === 'NSE_OFFICIAL' ? 'CONNECTED' : 'STANDBY',
        detail: nifty?.attribution.source === 'NSE_OFFICIAL' ? 'Live /api/allIndices' : 'Fallback to Yahoo on WAF/rate-limit'
      },
      {
        name: 'Indian Macro & Regulatory RSS',
        status: 'CONNECTED',
        detail: 'RBI / SEBI / NSE / Corporate feeds'
      }
    ],
    attribution: indianDataService.buildAttribution(
      nifty?.attribution.source || 'YAHOO_FINANCE',
      nifty?.attribution.freshness || 'DELAYED',
      nifty?.attribution.marketTimestamp,
      nifty?.attribution.confidence ?? 80
    )
  };
}
