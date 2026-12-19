import { indianDataService, mapWithConcurrency, resolveAccuratePrevClose } from './dataService';
import { GlobalMarketItem, GlobalMarketsReport } from './types';

const GLOBAL_UNIVERSE: Array<{ symbol: string; name: string; region: GlobalMarketItem['region'] }> = [
  // US Equities & Futures
  { symbol: '^GSPC', name: 'S&P 500', region: 'US' },
  { symbol: '^IXIC', name: 'NASDAQ Composite', region: 'US' },
  { symbol: '^DJI', name: 'Dow Jones Industrial', region: 'US' },
  { symbol: '^RUT', name: 'Russell 2000', region: 'US' },
  { symbol: 'ES=F', name: 'S&P 500 Futures', region: 'US' },
  { symbol: 'NQ=F', name: 'NASDAQ 100 Futures', region: 'US' },
  // Asia
  { symbol: '^N225', name: 'Nikkei 225', region: 'ASIA' },
  { symbol: '^HSI', name: 'Hang Seng', region: 'ASIA' },
  { symbol: '000001.SS', name: 'Shanghai Composite', region: 'ASIA' },
  { symbol: '^KS11', name: 'KOSPI', region: 'ASIA' },
  { symbol: '^TWII', name: 'Taiwan Weighted', region: 'ASIA' },
  // Europe
  { symbol: '^FTSE', name: 'FTSE 100', region: 'EUROPE' },
  { symbol: '^GDAXI', name: 'DAX', region: 'EUROPE' },
  { symbol: '^FCHI', name: 'CAC 40', region: 'EUROPE' },
  // Commodities
  { symbol: 'BZ=F', name: 'Brent Crude Oil', region: 'COMMODITIES' },
  { symbol: 'CL=F', name: 'WTI Crude Oil', region: 'COMMODITIES' },
  { symbol: 'GC=F', name: 'Gold Futures', region: 'COMMODITIES' },
  { symbol: 'SI=F', name: 'Silver Futures', region: 'COMMODITIES' },
  { symbol: 'NG=F', name: 'Natural Gas', region: 'COMMODITIES' },
  { symbol: 'HG=F', name: 'Copper', region: 'COMMODITIES' },
  // Currencies
  { symbol: 'DX-Y.NYB', name: 'US Dollar Index (DXY)', region: 'CURRENCIES' },
  { symbol: 'INR=X', name: 'USD/INR', region: 'CURRENCIES' },
  { symbol: 'EURUSD=X', name: 'EUR/USD', region: 'CURRENCIES' },
  { symbol: 'JPY=X', name: 'USD/JPY', region: 'CURRENCIES' },
  // Bonds & Yields
  { symbol: '^TNX', name: 'US 10Y Treasury Yield', region: 'BONDS' },
  { symbol: '^IRX', name: 'US Short-Term Yield (13W/2Y Proxy)', region: 'BONDS' },
  // Volatility
  { symbol: '^VIX', name: 'CBOE VIX', region: 'VOLATILITY' },
  { symbol: '^INDIAVIX', name: 'India VIX', region: 'VOLATILITY' }
];

function pearson(a: number[], b: number[]): number | null {
  const n = Math.min(a.length, b.length);
  if (n < 12) return null;
  const xs = a.slice(-n);
  const ys = b.slice(-n);
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  return den > 0 ? Number((num / den).toFixed(2)) : null;
}

function dailyReturns(closes: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i - 1] > 0) out.push((closes[i] - closes[i - 1]) / closes[i - 1]);
  }
  return out;
}

export async function analyzeGlobalMarkets(): Promise<GlobalMarketsReport> {
  const [niftySeries, sensexSeries] = await Promise.all([
    indianDataService.fetchCandles('NIFTY50', '1d', 45).catch(() => ({ candles: [] as any[] })),
    indianDataService.fetchCandles('SENSEX', '1d', 45).catch(() => ({ candles: [] as any[] }))
  ]);

  const niftyRet = dailyReturns(niftySeries.candles.map(c => c.close));
  const sensexRet = dailyReturns(sensexSeries.candles.map(c => c.close));

  const items: GlobalMarketItem[] = await mapWithConcurrency(GLOBAL_UNIVERSE, 6, async entry => {
    try {
      const { candles, meta } = await indianDataService.fetchCandles(entry.symbol, '1d', 45);
      const latest = candles[candles.length - 1];
      const price = Number(meta?.regularMarketPrice ?? latest.close);
      const prevClose = resolveAccuratePrevClose(candles, meta) ?? latest.close;
      const changePercent = prevClose > 0 ? Number((((price - prevClose) / prevClose) * 100).toFixed(2)) : null;
      const ret = dailyReturns(candles.map(c => c.close));

      return {
        symbol: entry.symbol,
        name: entry.name,
        region: entry.region,
        price: Number(price.toFixed(2)),
        changePercent,
        dayHigh: Number((meta?.regularMarketDayHigh ?? latest.high).toFixed(2)),
        dayLow: Number((meta?.regularMarketDayLow ?? latest.low).toFixed(2)),
        correlationWithNifty: pearson(ret, niftyRet),
        correlationWithSensex: pearson(ret, sensexRet),
        attribution: indianDataService.buildAttribution('YAHOO_FINANCE', 'DELAYED', latest.timestamp, 88)
      };
    } catch {
      return {
        symbol: entry.symbol,
        name: entry.name,
        region: entry.region,
        price: null,
        changePercent: null,
        dayHigh: null,
        dayLow: null,
        correlationWithNifty: null,
        correlationWithSensex: null,
        attribution: indianDataService.buildAttribution('UNAVAILABLE', 'UNAVAILABLE', undefined, 0)
      };
    }
  });

  const spx = items.find(i => i.symbol === '^GSPC')?.changePercent ?? 0;
  const ndx = items.find(i => i.symbol === '^IXIC')?.changePercent ?? 0;
  const usVix = items.find(i => i.symbol === '^VIX')?.price ?? 15;
  const brent = items.find(i => i.symbol === 'BZ=F')?.changePercent;
  const wti = items.find(i => i.symbol === 'CL=F')?.changePercent ?? 0;
  const crude = brent ?? wti;
  const usdinr = items.find(i => i.symbol === 'INR=X')?.changePercent ?? 0;
  const dxy = items.find(i => i.symbol === 'DX-Y.NYB')?.changePercent ?? 0;
  const us10y = items.find(i => i.symbol === '^TNX')?.changePercent ?? 0;
  const nikkei = items.find(i => i.symbol === '^N225')?.changePercent ?? 0;

  // For India: rising US equities & Asia = positive; surging Crude, DXY, US10Y, USD/INR, or US VIX = headwind
  const rawScore =
    spx * 18 +
    ndx * 12 +
    nikkei * 8 -
    Math.max(0, usVix - 18) * 3 -
    crude * 4 -
    dxy * 6 -
    us10y * 4 -
    usdinr * 10;
    crude * 4 -
    usdinr * 10;
  const globalSentimentScore = Math.max(-100, Math.min(100, Math.round(rawScore)));

  const overnightRiskLevel: GlobalMarketsReport['overnightRiskLevel'] =
    usVix >= 25 || Math.abs(spx) >= 1.8 || Math.abs(crude) >= 4
      ? 'HIGH'
      : usVix >= 20 || Math.abs(spx) >= 1.1 || Math.abs(crude) >= 2.5
        ? 'ELEVATED'
        : Math.abs(spx) >= 0.5
          ? 'MODERATE'
          : 'LOW';

  const summary = `Global sentiment ${globalSentimentScore >= 0 ? 'constructive' : 'cautious'} (score ${globalSentimentScore}): S&P 500 ${spx >= 0 ? '+' : ''}${spx}%, NASDAQ ${ndx >= 0 ? '+' : ''}${ndx}%, US VIX ${usVix}, Crude ${crude >= 0 ? '+' : ''}${crude}%, USD/INR ${usdinr >= 0 ? '+' : ''}${usdinr}%. Overnight risk: ${overnightRiskLevel}.`;

  return {
    updatedAt: Date.now(),
    items,
    overnightRiskLevel,
    globalSentimentScore,
    summary,
    attribution: indianDataService.buildAttribution('YAHOO_FINANCE', 'DELAYED', Date.now(), 88)
  };
}
