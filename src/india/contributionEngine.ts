import { getAllConstituents, getIndexById } from './catalog';
import { indianDataService, mapWithConcurrency } from './dataService';
import { isFeatureSetValid } from './mtfFeaturePipeline';
import {
  ConstituentDefinition,
  ConstituentMtfFeatureSet,
  ContributionItem,
  EnhancedContributionItem,
  EnhancedContributionReport,
  IndexContributionReport
} from './types';

export function computeEnhancedContribution(
  features: ConstituentMtfFeatureSet[],
  indexValue: number | null,
  indexChangePercent: number | null,
  concentrationThresholdPct = 55
): EnhancedContributionReport {
  const valid = features.filter(isFeatureSetValid);
  const totalWeight = valid.reduce((s, f) => s + f.weight, 0);
  const normFactor = totalWeight > 0 ? 100 / totalWeight : 1;

  let advances = 0;
  let declines = 0;
  for (const f of valid) {
    if (f.changePercent > 0.05) advances++;
    else if (f.changePercent < -0.05) declines++;
  }
  const majorityDeclining = valid.length > 0 && declines > advances;
  const majorityAdvancing = valid.length > 0 && advances > declines;

  let positivePoints = 0;
  let negativePoints = 0;
  let positivePctPts = 0;
  let negativePctPts = 0;

  const rawItems = valid.map(f => {
    const effWeight = Number((f.weight * normFactor).toFixed(2));
    const contribPctPts = Number(((effWeight / 100) * f.changePercent).toFixed(4));
    const estPts =
      indexValue != null && indexValue > 0
        ? Number(((contribPctPts / 100) * indexValue).toFixed(2))
        : contribPctPts;

    if (estPts >= 0) {
      positivePoints += estPts;
      positivePctPts += contribPctPts;
    } else {
      negativePoints += estPts;
      negativePctPts += contribPctPts;
    }

    const relStrength = Number((f.changePercent - (indexChangePercent ?? 0)).toFixed(2));
    let maskingSignal: EnhancedContributionItem['maskingSignal'] = 'NONE';
    if (effWeight >= 2.5 && estPts > 0 && majorityDeclining && f.changePercent > 0.4) {
      maskingSignal = 'MASKING_WEAKNESS';
    } else if (effWeight >= 2.5 && estPts < 0 && majorityAdvancing && f.changePercent < -0.4) {
      maskingSignal = 'MASKING_STRENGTH';
    }

    return {
      symbol: f.symbol,
      name: f.name,
      sector: f.sector,
      index_weight: effWeight,
      change_percent: Number(f.changePercent.toFixed(2)),
      estimated_index_points: estPts,
      contribution_pct_points: contribPctPts,
      share_of_move_pct: 0,
      relative_strength: relStrength,
      volume_expansion: f.rvol,
      maskingSignal,
      price: f.lastPrice
    } satisfies EnhancedContributionItem;
  });

  const grossPts = positivePoints + Math.abs(negativePoints);
  const allContributors = rawItems
    .map(item => {
      const denom = item.estimated_index_points >= 0 ? positivePoints : Math.abs(negativePoints);
      const share = denom > 0 ? Number(((Math.abs(item.estimated_index_points) / denom) * 100).toFixed(1)) : 0;
      return { ...item, share_of_move_pct: share };
    })
    .sort((a, b) => b.estimated_index_points - a.estimated_index_points);

  const top5Positive = allContributors.filter(c => c.estimated_index_points > 0).slice(0, 5);
  const top5Negative = [...allContributors]
    .filter(c => c.estimated_index_points < 0)
    .sort((a, b) => a.estimated_index_points - b.estimated_index_points)
    .slice(0, 5);

  const byAbs = [...allContributors].sort(
    (a, b) => Math.abs(b.estimated_index_points) - Math.abs(a.estimated_index_points)
  );
  const top3Abs = byAbs.slice(0, 3).reduce((s, c) => s + Math.abs(c.estimated_index_points), 0);
  const top5Abs = byAbs.slice(0, 5).reduce((s, c) => s + Math.abs(c.estimated_index_points), 0);
  const top3SharePct = grossPts > 0 ? Number(((top3Abs / grossPts) * 100).toFixed(1)) : 0;
  const top5SharePct = grossPts > 0 ? Number(((top5Abs / grossPts) * 100).toFixed(1)) : 0;
  const detected = grossPts > 0 && (top3SharePct >= concentrationThresholdPct || top5SharePct >= concentrationThresholdPct + 15);

  return {
    updatedAt: Date.now(),
    indexValue,
    indexChangePercent,
    totalEstimatedPoints: Number((positivePoints + negativePoints).toFixed(2)),
    positivePoints: Number(positivePoints.toFixed(2)),
    negativePoints: Number(negativePoints.toFixed(2)),
    top5Positive,
    top5Negative,
    allContributors,
    maskingStocks: allContributors.filter(c => c.maskingSignal !== 'NONE'),
    heavyweightConcentrationRisk: {
      detected,
      top3SharePct,
      top5SharePct,
      thresholdPct: concentrationThresholdPct,
      explanation: detected
        ? `Heavyweight Concentration Risk: Top 3 stocks drive ${top3SharePct}% (Top 5: ${top5SharePct}%) of gross index move.`
        : `Balanced contribution: Top 3 drive ${top3SharePct}% of gross index move.`
    },
    is_stale: valid.length === 0,
    source_type: valid.some(v => v.source_type === 'VERIFIED_EXCHANGE') ? 'VERIFIED_EXCHANGE' : 'DERIVED_ESTIMATE'
  };
}

function getWeightForIndex(def: ConstituentDefinition, indexId: string): number {
  switch (indexId) {
    case 'BANKNIFTY':
      return def.bankNiftyWeight ?? 0;
    case 'FINNIFTY':
      return def.finniftyWeight ?? 0;
    case 'SENSEX':
      return def.sensexWeight ?? 0;
    case 'NIFTY50':
    default:
      return def.niftyWeight;
  }
}

export async function calculateIndexContribution(
  indexId: 'NIFTY50' | 'SENSEX' | 'BANKNIFTY' | 'FINNIFTY' = 'NIFTY50'
): Promise<IndexContributionReport> {
  if (indexId === 'NIFTY50' || indexId === 'BANKNIFTY' || indexId === 'FINNIFTY') {
    await indianDataService.syncConstituentWeightsFromNse(indexId);
  }

  const indexMeta = getIndexById(indexId);
  const indexQuote = await indianDataService.fetchNormalizedQuote(indexId);
  const members = getAllConstituents().filter(c => getWeightForIndex(c, indexId) > 0);

  const quotes = await mapWithConcurrency(members, 10, async def => ({
    def,
    quote: await indianDataService.fetchNormalizedQuote(def.nseTicker)
  }));

  const allContributors: ContributionItem[] = [];
  let positiveContributionPct = 0;
  let negativeContributionPct = 0;

  const sectorAgg = new Map<string, { weight: number; contributionPct: number; sumMove: number; count: number }>();

  for (const { def, quote } of quotes) {
    const weight = getWeightForIndex(def, indexId);
    const movePct = quote.changePercent ?? 0;
    const contribPct = Number(((weight / 100) * movePct).toFixed(4));
    const contribPts =
      indexQuote.price != null ? Number(((contribPct / 100) * indexQuote.price).toFixed(2)) : null;

    if (contribPct >= 0) positiveContributionPct += contribPct;
    else negativeContributionPct += contribPct;

    allContributors.push({
      symbol: def.symbol,
      name: def.name,
      sector: def.sector,
      weight,
      stockChangePercent: Number(movePct.toFixed(2)),
      contributionPercentPoints: contribPct,
      contributionPoints: contribPts,
      price: quote.price
    });

    const sec = sectorAgg.get(def.sector) || { weight: 0, contributionPct: 0, sumMove: 0, count: 0 };
    sec.weight += weight;
    sec.contributionPct += contribPct;
    sec.sumMove += movePct;
    sec.count += 1;
    sectorAgg.set(def.sector, sec);
  }

  const sortedByContribDesc = [...allContributors].sort(
    (a, b) => b.contributionPercentPoints - a.contributionPercentPoints
  );
  const sortedByContribAsc = [...allContributors].sort(
    (a, b) => a.contributionPercentPoints - b.contributionPercentPoints
  );

  const topPositive = sortedByContribDesc.filter(c => c.contributionPercentPoints > 0).slice(0, 5);
  const topNegative = sortedByContribAsc.filter(c => c.contributionPercentPoints < 0).slice(0, 5);

  const sectorBreakdown = Array.from(sectorAgg.entries())
    .map(([sector, v]) => ({
      sector,
      weight: Number(v.weight.toFixed(2)),
      contributionPct: Number(v.contributionPct.toFixed(4)),
      avgStockMovePct: v.count > 0 ? Number((v.sumMove / v.count).toFixed(2)) : 0,
      stockCount: v.count
    }))
    .sort((a, b) => Math.abs(b.contributionPct) - Math.abs(a.contributionPct));

  const totalComputedContributionPct = Number((positiveContributionPct + negativeContributionPct).toFixed(4));
  const netAbs = Math.abs(totalComputedContributionPct);

  // Driver classification logic
  let driverClassification: IndexContributionReport['driverClassification'] = 'MIXED_CHOP';
  let driverExplanation = 'Index movement reflects balanced two-way constituent flows without a dominant single driver.';

  const top3Sum = allContributors
    .sort((a, b) => Math.abs(b.contributionPercentPoints) - Math.abs(a.contributionPercentPoints))
    .slice(0, 3)
    .reduce((s, c) => s + Math.abs(c.contributionPercentPoints), 0);

  const grossAbs = positiveContributionPct + Math.abs(negativeContributionPct);
  const posStocks = allContributors.filter(c => c.stockChangePercent > 0.1).length;
  const negStocks = allContributors.filter(c => c.stockChangePercent < -0.1).length;
  const totalStocks = Math.max(1, allContributors.length);

  const bankingSec = sectorBreakdown.find(s => s.sector === 'Banking');
  const itSec = sectorBreakdown.find(s => s.sector === 'IT');
  const energySec = sectorBreakdown.find(s => s.sector === 'Oil & Gas' || s.sector === 'Energy');

  if (netAbs < 0.08 && grossAbs < 0.35) {
    driverClassification = 'MIXED_CHOP';
    driverExplanation = `${indexMeta?.name || indexId} is range-bound with offsetting constituent moves.`;
  } else if (bankingSec && Math.abs(bankingSec.contributionPct) >= netAbs * 0.45 && Math.abs(bankingSec.contributionPct) > 0.08) {
    driverClassification = 'BANKING_LED';
    driverExplanation = `Banking stocks account for ${bankingSec.contributionPct >= 0 ? '+' : ''}${bankingSec.contributionPct.toFixed(2)}%pt of the index move.`;
  } else if (itSec && Math.abs(itSec.contributionPct) >= netAbs * 0.4 && Math.abs(itSec.contributionPct) > 0.08) {
    driverClassification = 'IT_LED';
    driverExplanation = `IT heavyweights drive ${itSec.contributionPct >= 0 ? '+' : ''}${itSec.contributionPct.toFixed(2)}%pt of the index move.`;
  } else if (energySec && Math.abs(energySec.contributionPct) >= netAbs * 0.4 && Math.abs(energySec.contributionPct) > 0.08) {
    driverClassification = 'ENERGY_LED';
    driverExplanation = `Oil & Gas / Energy stocks drive ${energySec.contributionPct >= 0 ? '+' : ''}${energySec.contributionPct.toFixed(2)}%pt of the move.`;
  } else if (grossAbs > 0 && top3Sum / grossAbs >= 0.55) {
    driverClassification = 'HEAVYWEIGHT_LED';
    driverExplanation = `Top 3 heavyweights account for ${((top3Sum / grossAbs) * 100).toFixed(0)}% of gross index contribution, indicating narrow leadership.`;
  } else if (posStocks / totalStocks >= 0.65 || negStocks / totalStocks >= 0.65) {
    driverClassification = 'BROAD_PARTICIPATION';
    driverExplanation = `Broad participation: ${posStocks} advancing vs ${negStocks} declining constituents.`;
  } else if (sectorBreakdown[0] && Math.abs(sectorBreakdown[0].contributionPct) > 0.08) {
    driverClassification = 'SECTOR_MOMENTUM';
    driverExplanation = `Led by ${sectorBreakdown[0].sector} (${sectorBreakdown[0].contributionPct >= 0 ? '+' : ''}${sectorBreakdown[0].contributionPct.toFixed(2)}%pt).`;
  }

  return {
    indexId,
    indexName: indexMeta?.name || indexId,
    indexValue: indexQuote.price,
    indexChangePercent: indexQuote.changePercent,
    totalComputedContributionPct,
    positiveContributionPct: Number(positiveContributionPct.toFixed(4)),
    negativeContributionPct: Number(negativeContributionPct.toFixed(4)),
    topPositive,
    topNegative,
    allContributors: sortedByContribDesc,
    sectorBreakdown,
    driverClassification,
    driverExplanation,
    attribution: indexQuote.attribution
  };
}
