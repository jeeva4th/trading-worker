import { TechnicalIndicators } from '../indicators';
import { getBankingConstituents, getIndexById } from './catalog';
import { indianDataService, mapWithConcurrency, resolveAccuratePrevClose } from './dataService';
import { BankingIntelligenceReport, IndianIndexDefinition, IndexQuote } from './types';

function pearsonCorrelation(a: number[], b: number[]): number | null {
  const n = Math.min(a.length, b.length);
  if (n < 10) return null;
  const xs = a.slice(-n);
  const ys = b.slice(-n);
  const meanX = xs.reduce((s, v) => s + v, 0) / n;
  const meanY = ys.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  return den > 0 ? Number((num / den).toFixed(3)) : null;
}

function toIndexQuote(def: IndianIndexDefinition | undefined, quote: Awaited<ReturnType<typeof indianDataService.fetchNormalizedQuote>>): IndexQuote | null {
  if (!def) return null;
  return {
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
    attribution: quote.attribution
  };
}

export async function analyzeBankingIntelligence(): Promise<BankingIntelligenceReport> {
  const bankIdxIds = ['BANKNIFTY', 'FINNIFTY', 'NIFTYPSUBANK', 'NIFTYPVTBANK', 'BANKEX'] as const;
  const [idxQuotes, niftySeries, bnSeries] = await Promise.all([
    Promise.all(bankIdxIds.map(async id => ({ id, def: getIndexById(id), quote: await indianDataService.fetchNormalizedQuote(id) }))),
    indianDataService.fetchCandles('NIFTY50', '1d', 60).catch(() => ({ candles: [] as any[] })),
    indianDataService.fetchCandles('BANKNIFTY', '1d', 60).catch(() => ({ candles: [] as any[] }))
  ]);

  const niftyReturns = niftySeries.candles.slice(1).map((c, i) => (c.close - niftySeries.candles[i].close) / niftySeries.candles[i].close);
  const bnReturns = bnSeries.candles.slice(1).map((c, i) => (c.close - bnSeries.candles[i].close) / bnSeries.candles[i].close);
  const correlationWithNifty = pearsonCorrelation(niftyReturns, bnReturns);

  const niftyLatest = niftySeries.candles[niftySeries.candles.length - 1];
  const niftyPrev = niftySeries.candles[niftySeries.candles.length - 2];
  const niftyPct = niftyLatest && niftyPrev ? ((niftyLatest.close - niftyPrev.close) / niftyPrev.close) * 100 : null;
  const bnQuote = idxQuotes.find(q => q.id === 'BANKNIFTY')?.quote;
  const relativeStrengthVsNiftyPct =
    bnQuote?.changePercent != null && niftyPct != null
      ? Number((bnQuote.changePercent - niftyPct).toFixed(2))
      : null;

  const bankDefs = getBankingConstituents();
  const banks = await mapWithConcurrency(bankDefs, 6, async def => {
    try {
      const { candles, meta } = await indianDataService.fetchCandles(def.nseTicker, '1d', 90);
      const latest = candles[candles.length - 1];
      const price = Number(meta?.regularMarketPrice ?? latest.close);
      const prevClose = resolveAccuratePrevClose(candles, meta) ?? latest.close;
      const changePercent = prevClose > 0 ? Number((((price - prevClose) / prevClose) * 100).toFixed(2)) : 0;
      const volume = Number(meta?.regularMarketVolume ?? latest.volume ?? 0);
      const volSma = TechnicalIndicators.getVolumeSMA(candles, 20);
      const avgVol = volSma[volSma.length - 1] ?? 0;
      const relativeVolume = avgVol > 0 ? Number((volume / avgVol).toFixed(2)) : null;

      const ema20 = TechnicalIndicators.getEMA(candles, 20).pop() ?? price;
      const ema50 = TechnicalIndicators.getEMA(candles, 50).pop() ?? price;
      const rsi14 = TechnicalIndicators.getRSI(candles, 14).pop() ?? null;

      const high20 = Math.max(...candles.slice(-21, -1).map(c => c.high));
      const low20 = Math.min(...candles.slice(-21, -1).map(c => c.low));
      const breakoutState: 'BREAKOUT' | 'BREAKDOWN' | 'NONE' =
        price > high20 ? 'BREAKOUT' : price < low20 ? 'BREAKDOWN' : 'NONE';

      const weight = def.bankNiftyWeight ?? 0;
      return {
        symbol: def.symbol,
        name: def.name,
        group: (def.industry.includes('Small Finance') ? 'SFB' : def.isPsuBank ? 'PSU' : 'PRIVATE') as 'PRIVATE' | 'PSU' | 'SFB',
        price: Number(price.toFixed(2)),
        changePercent,
        bankNiftyWeight: weight,
        contributionPct: Number(((weight / 100) * changePercent).toFixed(4)),
        relativeVolume,
        rsi14: rsi14 != null ? Number(rsi14.toFixed(1)) : null,
        trend: (price > ema20 && ema20 > ema50 ? 'BULLISH' : price < ema20 && ema20 < ema50 ? 'BEARISH' : 'NEUTRAL') as 'BULLISH' | 'BEARISH' | 'NEUTRAL',
        breakoutState
      };
    } catch {
      return {
        symbol: def.symbol,
        name: def.name,
        group: (def.isPsuBank ? 'PSU' : 'PRIVATE') as 'PRIVATE' | 'PSU' | 'SFB',
        price: null,
        changePercent: null,
        bankNiftyWeight: def.bankNiftyWeight ?? 0,
        contributionPct: 0,
        relativeVolume: null,
        rsi14: null,
        trend: 'NEUTRAL' as const,
        breakoutState: 'NONE' as const
      };
    }
  });

  const privValid = banks.filter(b => b.group === 'PRIVATE' && b.changePercent != null);
  const psuValid = banks.filter(b => b.group === 'PSU' && b.changePercent != null);
  const privateAvg = privValid.length > 0 ? Number((privValid.reduce((s, b) => s + (b.changePercent ?? 0), 0) / privValid.length).toFixed(2)) : null;
  const psuAvg = psuValid.length > 0 ? Number((psuValid.reduce((s, b) => s + (b.changePercent ?? 0), 0) / psuValid.length).toFixed(2)) : null;
  const spreadPct = privateAvg != null && psuAvg != null ? Number((privateAvg - psuAvg).toFixed(2)) : null;
  const leader =
    spreadPct == null || Math.abs(spreadPct) < 0.15
      ? 'BALANCED'
      : spreadPct > 0
        ? 'PRIVATE_BANKS'
        : 'PSU_BANKS';

  let advances = 0;
  let declines = 0;
  let unchanged = 0;
  for (const b of banks) {
    if (b.changePercent == null) continue;
    if (b.changePercent > 0.05) advances++;
    else if (b.changePercent < -0.05) declines++;
    else unchanged++;
  }

  return {
    updatedAt: Date.now(),
    indices: {
      bankNifty: toIndexQuote(idxQuotes[0].def, idxQuotes[0].quote),
      finNifty: toIndexQuote(idxQuotes[1].def, idxQuotes[1].quote),
      psuBank: toIndexQuote(idxQuotes[2].def, idxQuotes[2].quote),
      privateBank: toIndexQuote(idxQuotes[3].def, idxQuotes[3].quote),
      bankex: toIndexQuote(idxQuotes[4].def, idxQuotes[4].quote)
    },
    banks: banks.sort((a, b) => b.bankNiftyWeight - a.bankNiftyWeight),
    privateVsPsu: {
      privateAvgChangePct: privateAvg,
      psuAvgChangePct: psuAvg,
      leader,
      spreadPct
    },
    breadth: {
      advances,
      declines,
      unchanged,
      adRatio: declines > 0 ? Number((advances / declines).toFixed(2)) : advances > 0 ? advances : null
    },
    correlationWithNifty,
    relativeStrengthVsNiftyPct,
    attribution: bnQuote?.attribution || indianDataService.buildAttribution('YAHOO_FINANCE', 'DELAYED', Date.now(), 85)
  };
}
