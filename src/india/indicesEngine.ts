import { getIndexCatalog } from './catalog';
import { indianDataService } from './dataService';
import { IndexCategory, IndexQuote } from './types';

export interface AllIndicesReport {
  updatedAt: number;
  dynamicNseSynced: boolean;
  totalCount: number;
  byCategory: Record<IndexCategory, IndexQuote[]>;
  indices: IndexQuote[];
}

export async function fetchAllIndianIndices(categoryFilter?: IndexCategory): Promise<AllIndicesReport> {
  const syncResult = await Promise.race([
    indianDataService.syncDynamicCatalogFromNse(),
    new Promise<{ synced: boolean; count: number }>(res => setTimeout(() => res({ synced: false, count: getIndexCatalog().length }), 700))
  ]);
  let catalog = getIndexCatalog();
  if (categoryFilter) {
    catalog = catalog.filter(i => i.category === categoryFilter);
  }

  const batch = await indianDataService.fetchIndexQuotesBatch(catalog);
  const indices: IndexQuote[] = batch.map(({ def, quote, nseExtra }) => ({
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

  const byCategory: Record<IndexCategory, IndexQuote[]> = {
    BROAD: [],
    SECTORAL: [],
    THEMATIC: [],
    BSE: [],
    VOLATILITY: []
  };
  for (const idx of indices) {
    byCategory[idx.category].push(idx);
  }

  return {
    updatedAt: Date.now(),
    dynamicNseSynced: syncResult.synced,
    totalCount: indices.length,
    byCategory,
    indices
  };
}
