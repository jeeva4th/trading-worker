import {
  GlobalMarketsReport,
  InstitutionalActivityReport,
  SectorRotationReport
} from '../india/types';
import { IndianMarketOverviewReport } from '../india/marketOverview';
import { MarketBreadthReport } from '../india/types';

export interface RelationshipSignal {
  id: string;
  title: string;
  status: 'CONFIRMED' | 'HEADWIND' | 'DIVERGENCE' | 'BREAKDOWN' | 'NEUTRAL' | 'UNAVAILABLE';
  historicalBaseline: string;
  observedState: string;
  interpretation: string;
  impactOnIndia: 'POSITIVE' | 'NEGATIVE' | 'MIXED' | 'NEUTRAL';
}

export interface RelationshipGraphNode {
  id: string;
  tier: 'GLOBAL_MARKETS' | 'INDIAN_MARKETS' | 'SECTORS' | 'STOCKS' | 'PRICE_ACTION';
  label: string;
  valueText: string;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNKNOWN';
}

export interface RelationshipGraphEdge {
  from: string;
  to: string;
  relation: string;
  strength: number; // -1 to +1
  breakdownDetected: boolean;
}

export interface MarketCorrelationReport {
  updatedAt: number;
  relationships: RelationshipSignal[];
  breakdowns: string[];
  netCorrelationBias: 'RISK_ON' | 'RISK_OFF' | 'DIVERGENT' | 'NEUTRAL';
  graph: {
    nodes: RelationshipGraphNode[];
    edges: RelationshipGraphEdge[];
  };
  summary: string;
}

function findGlobal(global: GlobalMarketsReport | null, symbol: string) {
  return global?.items.find(i => i.symbol === symbol) ?? null;
}

/**
 * Intelligent Market Correlation Engine:
 * Evaluates cross-asset contextual relationships, correlation breakdowns,
 * and builds a causal relationship graph from Global -> India -> Sectors -> Stocks -> Price Action.
 */
export class MarketCorrelationEngine {
  static analyze(params: {
    global: GlobalMarketsReport | null;
    overview: IndianMarketOverviewReport | null;
    sectors: SectorRotationReport | null;
    breadth: MarketBreadthReport | null;
    institutional: InstitutionalActivityReport | null;
    topStocks?: Array<{ symbol: string; changePercent: number | null; contributionPercentPoints?: number }>;
  }): MarketCorrelationReport {
    const { global, overview, sectors, breadth, institutional, topStocks = [] } = params;
    const relationships: RelationshipSignal[] = [];
    const breakdowns: string[] = [];

    const brent = findGlobal(global, 'BZ=F') ?? findGlobal(global, 'CL=F');
    const usdinr = findGlobal(global, 'INR=X');
    const dxy = findGlobal(global, 'DX-Y.NYB');
    const us10y = findGlobal(global, '^TNX');
    const spx = findGlobal(global, '^GSPC');
    const nikkei = findGlobal(global, '^N225');
    const hsi = findGlobal(global, '^HSI');

    const nifty = overview?.coreIndices.find(i => i.id === 'NIFTY50');
    const bankNifty = overview?.coreIndices.find(i => i.id === 'BANKNIFTY');
    const indiaVix = overview?.coreIndices.find(i => i.id === 'INDIAVIX');
    const bankSector = sectors?.sectors.find(s => s.indexId === 'BANKNIFTY');

    // 1. Crude Oil + INR -> Indian Macro Pressure
    const crudeChg = brent?.changePercent ?? null;
    const inrChg = usdinr?.changePercent ?? null;
    if (crudeChg !== null && inrChg !== null) {
      const pressure = crudeChg > 1.0 && inrChg > 0.15;
      const tailwind = crudeChg < -1.0 && inrChg < -0.1;
      relationships.push({
        id: 'crude_inr_india',
        title: 'Crude Oil + USD/INR → India Imported Inflation',
        status: pressure ? 'HEADWIND' : tailwind ? 'CONFIRMED' : 'NEUTRAL',
        historicalBaseline: `Crude/NIFTY corr: ${brent?.correlationWithNifty ?? 'N/A'}`,
        observedState: `Crude ${crudeChg >= 0 ? '+' : ''}${crudeChg}%, USD/INR ${inrChg >= 0 ? '+' : ''}${inrChg}%`,
        interpretation: pressure
          ? 'Crude rising alongside INR depreciation creates imported inflation and margin pressure on Indian equities.'
          : tailwind
            ? 'Softening crude and firmer INR act as macro tailwinds for India.'
            : 'Crude & INR movements remain within normal non-stress bounds.',
        impactOnIndia: pressure ? 'NEGATIVE' : tailwind ? 'POSITIVE' : 'NEUTRAL'
      });
    }

    // 2. US 10Y Yield + DXY -> EM Flow Pressure
    const y10Chg = us10y?.changePercent ?? null;
    const dxyChg = dxy?.changePercent ?? null;
    if (y10Chg !== null || dxyChg !== null) {
      const emPressure = (y10Chg ?? 0) > 1.0 && (dxyChg ?? 0) > 0.25;
      const emRelief = (y10Chg ?? 0) < -1.0 && (dxyChg ?? 0) < -0.25;
      relationships.push({
        id: 'us10y_dxy_em',
        title: 'US 10Y Yield + DXY → Emerging Market Liquidity',
        status: emPressure ? 'HEADWIND' : emRelief ? 'CONFIRMED' : 'NEUTRAL',
        historicalBaseline: `DXY/NIFTY corr: ${dxy?.correlationWithNifty ?? 'N/A'}`,
        observedState: `US10Y ${y10Chg != null ? `${y10Chg >= 0 ? '+' : ''}${y10Chg}%` : 'N/A'}, DXY ${dxyChg != null ? `${dxyChg >= 0 ? '+' : ''}${dxyChg}%` : 'N/A'}`,
        interpretation: emPressure
          ? 'Rising US yields and stronger DXY tighten global dollar liquidity and pressure FII inflows.'
          : emRelief
            ? 'Cooling US yields and softer DXY support risk-on EM equity flows.'
            : 'Rates and Dollar index show muted cross-asset stress.',
        impactOnIndia: emPressure ? 'NEGATIVE' : emRelief ? 'POSITIVE' : 'NEUTRAL'
      });
    }

    // 3. US/Asia Divergence Check
    const spxChg = spx?.changePercent ?? null;
    const asiaAvg =
      nikkei?.changePercent != null && hsi?.changePercent != null
        ? Number(((nikkei.changePercent + hsi.changePercent) / 2).toFixed(2))
        : nikkei?.changePercent ?? hsi?.changePercent ?? null;
    const niftyChg = nifty?.changePercent ?? null;

    if (niftyChg !== null && asiaAvg !== null) {
      const divergence = (niftyChg > 0.35 && asiaAvg < -0.45) || (niftyChg < -0.35 && asiaAvg > 0.45);
      if (divergence) {
        breakdowns.push(`India/Asia Divergence: NIFTY ${niftyChg}% vs Asia avg ${asiaAvg}%.`);
      }
      relationships.push({
        id: 'asia_india_divergence',
        title: 'Regional Asia vs NIFTY Coupling',
        status: divergence ? 'DIVERGENCE' : 'CONFIRMED',
        historicalBaseline: `Nikkei/NIFTY corr: ${nikkei?.correlationWithNifty ?? 'N/A'}`,
        observedState: `NIFTY ${niftyChg >= 0 ? '+' : ''}${niftyChg}% vs Asia avg ${asiaAvg >= 0 ? '+' : ''}${asiaAvg}%`,
        interpretation: divergence
          ? 'NIFTY is decoupling from broader Asian equity direction; watch for domestic catalyst or mean-reversion.'
          : 'Indian equities are trading broadly aligned with Asian regional risk tone.',
        impactOnIndia: divergence ? 'MIXED' : asiaAvg >= 0 ? 'POSITIVE' : 'NEGATIVE'
      });
    }

    // 4. India VIX vs NIFTY Relationship (Normally inversely correlated)
    const vixChg = indiaVix?.changePercent ?? null;
    const vixLevel = indiaVix?.value ?? null;
    if (niftyChg !== null && vixChg !== null) {
      const uncertainty = vixChg > 2.5 && niftyChg < -0.25;
      const anomalousCoRise = vixChg > 4.0 && niftyChg > 0.4;
      if (anomalousCoRise) {
        breakdowns.push(`VIX/NIFTY Correlation Breakdown: Both NIFTY (+${niftyChg}%) and India VIX (+${vixChg}%) rising together.`);
      }
      relationships.push({
        id: 'indiavix_nifty',
        title: 'India VIX ↔ NIFTY 50 Volatility Coupling',
        status: anomalousCoRise ? 'BREAKDOWN' : uncertainty ? 'HEADWIND' : 'CONFIRMED',
        historicalBaseline: 'Normally negative correlation (VIX spikes as NIFTY sells off)',
        observedState: `India VIX ${vixLevel ?? 'N/A'} (${vixChg >= 0 ? '+' : ''}${vixChg}%), NIFTY ${niftyChg >= 0 ? '+' : ''}${niftyChg}%`,
        interpretation: anomalousCoRise
          ? 'Unusual co-rally in spot and VIX signals heavy event hedging or aggressive call demand ahead of a catalyst.'
          : uncertainty
            ? 'Rising India VIX alongside falling NIFTY confirms expanding hedging demand and downside uncertainty.'
            : 'Volatility relationship remains normal.',
        impactOnIndia: uncertainty || anomalousCoRise ? 'NEGATIVE' : 'NEUTRAL'
      });
    }

    // 5. Banking Sector vs BANK NIFTY Confirmation
    const bnChg = bankNifty?.changePercent ?? null;
    const bankSecChg = bankSector?.dayChangePct ?? null;
    if (bnChg !== null && bankSecChg !== null) {
      const confirmed = (bnChg > 0.3 && bankSecChg > 0.3) || (bnChg < -0.3 && bankSecChg < -0.3);
      relationships.push({
        id: 'banking_sector_confirmation',
        title: 'Banking Sector Flow ↔ BANK NIFTY Structure',
        status: confirmed ? 'CONFIRMED' : 'NEUTRAL',
        historicalBaseline: 'High structural coupling (~33% NIFTY weight)',
        observedState: `BANK NIFTY ${bnChg >= 0 ? '+' : ''}${bnChg}% | Banking Sector ${bankSecChg >= 0 ? '+' : ''}${bankSecChg}%`,
        interpretation: confirmed
          ? 'Banking constituents confirm index direction with aligned institutional leadership.'
          : 'Banking leadership is mixed; index moves lack concentrated financial-sector conviction.',
        impactOnIndia: bnChg > 0.3 && confirmed ? 'POSITIVE' : bnChg < -0.3 && confirmed ? 'NEGATIVE' : 'NEUTRAL'
      });
    }

    // 6. FII vs DII Institutional Divergence
    const fiiNet = institutional?.fiiDiiCash.available ? institutional.fiiDiiCash.fiiNetCr : null;
    const diiNet = institutional?.fiiDiiCash.available ? institutional.fiiDiiCash.diiNetCr : null;
    if (fiiNet !== null && diiNet !== null) {
      const div = (fiiNet < -250 && diiNet > 250) || (fiiNet > 250 && diiNet < -250);
      if (div) {
        breakdowns.push(`Institutional Divergence: FII Net ₹${fiiNet} Cr vs DII Net ₹${diiNet} Cr.`);
      }
      relationships.push({
        id: 'fii_dii_divergence',
        title: 'FII ↔ DII Institutional Flow Balance',
        status: div ? 'DIVERGENCE' : 'CONFIRMED',
        historicalBaseline: 'EOD Cash Market Institutional Flow',
        observedState: `FII ₹${fiiNet} Cr | DII ₹${diiNet} Cr`,
        interpretation: div
          ? 'Foreign and domestic institutions are on opposite sides, often creating two-way intraday chop.'
          : fiiNet > 0 && diiNet > 0
            ? 'Synchronized FII + DII buying supports sustained trend continuation.'
            : 'Synchronized institutional distribution increases downside risk.',
        impactOnIndia: fiiNet + diiNet > 300 ? 'POSITIVE' : fiiNet + diiNet < -300 ? 'NEGATIVE' : 'MIXED'
      });
    } else {
      relationships.push({
        id: 'fii_dii_divergence',
        title: 'FII ↔ DII Institutional Flow Balance',
        status: 'UNAVAILABLE',
        historicalBaseline: 'NSE EOD FII/DII Feed',
        observedState: 'FII/DII feed unavailable or pending EOD publication',
        interpretation: 'Institutional cash flow not fabricated; reduced confidence applied.',
        impactOnIndia: 'NEUTRAL'
      });
    }

    // Relationship Graph: GLOBAL_MARKETS -> INDIAN_MARKETS -> SECTORS -> STOCKS -> PRICE_ACTION
    const leaderSector = sectors?.strongestToday;
    const laggardSector = sectors?.weakestToday;
    const topStock = topStocks[0];

    const nodes: RelationshipGraphNode[] = [
      {
        id: 'global_equities',
        tier: 'GLOBAL_MARKETS',
        label: 'Global Equities (SPX/Asia)',
        valueText: `SPX ${spxChg != null ? `${spxChg}%` : 'N/A'} | Asia ${asiaAvg != null ? `${asiaAvg}%` : 'N/A'}`,
        bias: spxChg == null ? 'UNKNOWN' : spxChg > 0.2 ? 'BULLISH' : spxChg < -0.2 ? 'BEARISH' : 'NEUTRAL'
      },
      {
        id: 'global_macro',
        tier: 'GLOBAL_MARKETS',
        label: 'Macro Drivers (Crude/DXY/10Y)',
        valueText: `Brent ${crudeChg ?? 'N/A'}% | DXY ${dxyChg ?? 'N/A'}% | 10Y ${y10Chg ?? 'N/A'}%`,
        bias: (crudeChg ?? 0) > 1.2 || (dxyChg ?? 0) > 0.3 ? 'BEARISH' : (crudeChg ?? 0) < -1.0 ? 'BULLISH' : 'NEUTRAL'
      },
      {
        id: 'indian_indices',
        tier: 'INDIAN_MARKETS',
        label: 'NIFTY 50 & Breadth',
        valueText: `NIFTY ${niftyChg ?? 'N/A'}% | Adv ${breadth?.advancePct ?? 'N/A'}% | VIX ${vixLevel ?? 'N/A'}`,
        bias: overview?.marketTrend === 'BULLISH' ? 'BULLISH' : overview?.marketTrend === 'BEARISH' ? 'BEARISH' : 'NEUTRAL'
      },
      {
        id: 'sectors_flow',
        tier: 'SECTORS',
        label: 'Sector Leadership',
        valueText: leaderSector
          ? `Lead: ${leaderSector.sectorName} (${leaderSector.dayChangePct}%) | Lag: ${laggardSector?.sectorName ?? 'N/A'}`
          : 'Unavailable',
        bias: (leaderSector?.dayChangePct ?? 0) > 0.4 ? 'BULLISH' : (laggardSector?.dayChangePct ?? 0) < -0.6 ? 'BEARISH' : 'NEUTRAL'
      },
      {
        id: 'stock_movers',
        tier: 'STOCKS',
        label: 'Index Heavyweights',
        valueText: topStock ? `${topStock.symbol} (${topStock.changePercent ?? 'N/A'}%)` : 'NIFTY50 Leaders',
        bias: topStock?.changePercent != null ? (topStock.changePercent > 0.3 ? 'BULLISH' : topStock.changePercent < -0.3 ? 'BEARISH' : 'NEUTRAL') : 'UNKNOWN'
      },
      {
        id: 'price_action',
        tier: 'PRICE_ACTION',
        label: 'Intraday Structure & VWAP',
        valueText: breadth?.divergenceDetected ? `Breadth Divergence (${breadth.divergenceType})` : 'Structure Aligned',
        bias: breadth?.divergenceDetected ? 'NEUTRAL' : overview?.marketTrend === 'BULLISH' ? 'BULLISH' : overview?.marketTrend === 'BEARISH' ? 'BEARISH' : 'NEUTRAL'
      }
    ];

    const edges: RelationshipGraphEdge[] = [
      {
        from: 'global_equities',
        to: 'indian_indices',
        relation: 'Overnight Risk Sentiment',
        strength: spx?.correlationWithNifty ?? 0.4,
        breakdownDetected: breakdowns.some(b => b.includes('Divergence'))
      },
      {
        from: 'global_macro',
        to: 'indian_indices',
        relation: 'Inflation / Yield / FX Transmission',
        strength: brent?.correlationWithNifty ?? -0.25,
        breakdownDetected: false
      },
      {
        from: 'indian_indices',
        to: 'sectors_flow',
        relation: 'Capital Rotation',
        strength: 0.7,
        breakdownDetected: false
      },
      {
        from: 'sectors_flow',
        to: 'stock_movers',
        relation: 'Constituent Attribution',
        strength: 0.8,
        breakdownDetected: false
      },
      {
        from: 'stock_movers',
        to: 'price_action',
        relation: 'VWAP / Liquidity Sweep Execution',
        strength: 0.75,
        breakdownDetected: Boolean(breadth?.divergenceDetected)
      }
    ];

    const posCount = relationships.filter(r => r.impactOnIndia === 'POSITIVE').length;
    const negCount = relationships.filter(r => r.impactOnIndia === 'NEGATIVE').length;
    const netCorrelationBias: MarketCorrelationReport['netCorrelationBias'] =
      breakdowns.length >= 2
        ? 'DIVERGENT'
        : posCount > negCount + 1
          ? 'RISK_ON'
          : negCount > posCount + 1
            ? 'RISK_OFF'
            : breakdowns.length === 1
              ? 'DIVERGENT'
              : 'NEUTRAL';

    const summary =
      breakdowns.length > 0
        ? `Cross-Market Breakdown Alert: ${breakdowns[0]} (${netCorrelationBias})`
        : `Cross-Market State: ${netCorrelationBias} (${posCount} tailwinds, ${negCount} headwinds across ${relationships.length} monitored links).`;

    return {
      updatedAt: Date.now(),
      relationships,
      breakdowns,
      netCorrelationBias,
      graph: { nodes, edges },
      summary
    };
  }
}
