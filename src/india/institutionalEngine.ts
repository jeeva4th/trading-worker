import { indianDataService } from './dataService';
import { InstitutionalActivityReport } from './types';

export async function fetchInstitutionalActivity(): Promise<InstitutionalActivityReport> {
  const [fiiDiiRaw, largeDealsRaw] = await Promise.all([
    indianDataService.fetchNseJson<any[]>('/api/fiidiiTradeReact', 60_000),
    indianDataService.fetchNseJson<any>('/api/snapshot-capital-market-largedeal', 60_000)
  ]);

  const missingDataNotes: string[] = [];

  let fiiDiiCash: InstitutionalActivityReport['fiiDiiCash'] = {
    available: false,
    date: null,
    fiiBuyCr: null,
    fiiSellCr: null,
    fiiNetCr: null,
    diiBuyCr: null,
    diiSellCr: null,
    diiNetCr: null,
    attribution: indianDataService.buildAttribution('UNAVAILABLE', 'UNAVAILABLE', undefined, 0)
  };

  if (Array.isArray(fiiDiiRaw) && fiiDiiRaw.length > 0) {
    const fii = fiiDiiRaw.find(r => String(r.category || '').toUpperCase().includes('FII') || String(r.category || '').toUpperCase().includes('FPI'));
    const dii = fiiDiiRaw.find(r => String(r.category || '').toUpperCase().includes('DII'));
    if (fii || dii) {
      fiiDiiCash = {
        available: true,
        date: fii?.date || dii?.date || null,
        fiiBuyCr: fii?.buyValue != null ? Number(fii.buyValue) : null,
        fiiSellCr: fii?.sellValue != null ? Number(fii.sellValue) : null,
        fiiNetCr: fii?.netValue != null ? Number(fii.netValue) : null,
        diiBuyCr: dii?.buyValue != null ? Number(dii.buyValue) : null,
        diiSellCr: dii?.sellValue != null ? Number(dii.sellValue) : null,
        diiNetCr: dii?.netValue != null ? Number(dii.netValue) : null,
        attribution: indianDataService.buildAttribution('NSE_OFFICIAL', 'EOD', Date.now(), 95)
      };
    }
  } else {
    missingDataNotes.push('Official NSE FII/DII EOD cash flow endpoint (/api/fiidiiTradeReact) did not respond (NSE WAF or EOD pending).');
  }

  const largeDeals: InstitutionalActivityReport['largeDeals'] = [];
  if (largeDealsRaw) {
    const bulk = Array.isArray(largeDealsRaw.BULK_DEALS_DATA) ? largeDealsRaw.BULK_DEALS_DATA : [];
    const block = Array.isArray(largeDealsRaw.BLOCK_DEALS_DATA) ? largeDealsRaw.BLOCK_DEALS_DATA : [];
    for (const row of bulk.slice(0, 15)) {
      largeDeals.push({
        symbol: String(row.symbol || '').toUpperCase(),
        dealType: 'BULK',
        clientName: String(row.clientName || 'N/A'),
        side: String(row.buySell || '').toUpperCase().includes('BUY') ? 'BUY' : String(row.buySell || '').toUpperCase().includes('SELL') ? 'SELL' : 'UNKNOWN',
        quantity: row.qty != null ? Number(row.qty) : null,
        price: row.watp != null ? Number(row.watp) : null,
        date: String(row.date || '')
      });
    }
    for (const row of block.slice(0, 15)) {
      largeDeals.push({
        symbol: String(row.symbol || '').toUpperCase(),
        dealType: 'BLOCK',
        clientName: String(row.clientName || 'N/A'),
        side: String(row.buySell || '').toUpperCase().includes('BUY') ? 'BUY' : String(row.buySell || '').toUpperCase().includes('SELL') ? 'SELL' : 'UNKNOWN',
        quantity: row.qty != null ? Number(row.qty) : null,
        price: row.watp != null ? Number(row.watp) : null,
        date: String(row.date || '')
      });
    }
  } else {
    missingDataNotes.push('NSE Bulk/Block deals snapshot unavailable; no inferred deals fabricated.');
  }

  missingDataNotes.push('Participant-wise F&O OI (Index/Stock Futures) and SEBI Insider/Promoter SAST disclosures are EOD/exchange-filing feeds and require NSE bhavcopy/API access.');

  return {
    updatedAt: Date.now(),
    fiiDiiCash,
    derivativesPositioning: {
      available: false,
      note: 'Participant-wise F&O OI requires NSE EOD Participant OI CSV/API; not inferred from price.',
      indexFuturesNetOi: null,
      stockFuturesNetOi: null,
      optionsNetOi: null,
      attribution: indianDataService.buildAttribution('UNAVAILABLE', 'EOD', undefined, 0)
    },
    largeDeals,
    deliveryMetrics: [],
    insiderPromoterActivity: {
      available: false,
      items: [],
      attribution: indianDataService.buildAttribution('UNAVAILABLE', 'EOD', undefined, 0)
    },
    missingDataNotes
  };
}
