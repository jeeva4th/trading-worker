export type InstrumentMarketType =
  | 'binance_futures'
  | 'binance_spot'
  | 'nse_index'
  | 'nse_fo'
  | 'solana_dex';

export interface CanonicalInstrument {
  canonicalId: string;
  displaySymbol: string;
  aliases: string[];
  exchange: 'binance' | 'nse' | 'bse' | 'solana';
  marketType: InstrumentMarketType;
  ccxtSymbol: string;
  restSymbol: string;
  tvSymbol: string;
  tvBasisNote?: string;
  pricePrecision: number;
  tickSize: number;
  minQty: number;
  qtyStep: number;
  minNotional: number;
  precisionHydrated: boolean;
  timezone: 'UTC' | 'Asia/Kolkata';
  sessionHours: {
    open: string;
    close: string;
    is24x7: boolean;
  };
  stalenessThresholdMs: number;
}

export const INSTRUMENT_REGISTRY: CanonicalInstrument[] = [
  {
    canonicalId: 'BTC-USDT-SPOT',
    displaySymbol: 'BTC/USDT',
    aliases: ['BTCUSDT', 'BTC/USDT', 'BINANCE:BTCUSDT', 'BTC'],
    exchange: 'binance',
    marketType: 'binance_spot',
    ccxtSymbol: 'BTC/USDT',
    restSymbol: 'BTCUSDT',
    tvSymbol: 'BINANCE:BTCUSDT',
    pricePrecision: 2,
    tickSize: 0.01,
    minQty: 0.00001,
    qtyStep: 0.00001,
    minNotional: 5,
    precisionHydrated: false,
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true },
    stalenessThresholdMs: 3000
  },
  {
    canonicalId: 'XAU-USDT-PERP',
    displaySymbol: 'XAU/USD',
    aliases: ['XAUUSD', 'XAU/USD', 'XAU/USDT', 'XAUUSDT', 'XAU/USDT:USDT', 'GOLD', 'BINANCE:XAUUSDT.P', 'OANDA:XAUUSD'],
    exchange: 'binance',
    marketType: 'binance_futures',
    ccxtSymbol: 'XAU/USDT:USDT',
    restSymbol: 'XAUUSDT',
    tvSymbol: 'BINANCE:XAUUSDT.P',
    tvBasisNote: 'Matched to Binance Futures XAUUSDT Perpetual (no OANDA spot mismatch)',
    pricePrecision: 2,
    tickSize: 0.01,
    minQty: 0.001,
    qtyStep: 0.001,
    minNotional: 5,
    precisionHydrated: false,
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true },
    stalenessThresholdMs: 3000
  },
  {
    canonicalId: 'ETH-USDT-SPOT',
    displaySymbol: 'ETH/USDT',
    aliases: ['ETHUSDT', 'ETH/USDT', 'BINANCE:ETHUSDT', 'ETH'],
    exchange: 'binance',
    marketType: 'binance_spot',
    ccxtSymbol: 'ETH/USDT',
    restSymbol: 'ETHUSDT',
    tvSymbol: 'BINANCE:ETHUSDT',
    pricePrecision: 2,
    tickSize: 0.01,
    minQty: 0.0001,
    qtyStep: 0.0001,
    minNotional: 5,
    precisionHydrated: false,
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true },
    stalenessThresholdMs: 3000
  },
  {
    canonicalId: 'SOL-USDT-SPOT',
    displaySymbol: 'SOL/USDT',
    aliases: ['SOLUSDT', 'SOL/USDT', 'BINANCE:SOLUSDT', 'SOL'],
    exchange: 'binance',
    marketType: 'binance_spot',
    ccxtSymbol: 'SOL/USDT',
    restSymbol: 'SOLUSDT',
    tvSymbol: 'BINANCE:SOLUSDT',
    pricePrecision: 2,
    tickSize: 0.01,
    minQty: 0.001,
    qtyStep: 0.001,
    minNotional: 5,
    precisionHydrated: false,
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true },
    stalenessThresholdMs: 3000
  },
  {
    canonicalId: 'BNB-USDT-SPOT',
    displaySymbol: 'BNB/USDT',
    aliases: ['BNBUSDT', 'BNB/USDT', 'BINANCE:BNBUSDT', 'BNB'],
    exchange: 'binance',
    marketType: 'binance_spot',
    ccxtSymbol: 'BNB/USDT',
    restSymbol: 'BNBUSDT',
    tvSymbol: 'BINANCE:BNBUSDT',
    pricePrecision: 2,
    tickSize: 0.01,
    minQty: 0.001,
    qtyStep: 0.001,
    minNotional: 5,
    precisionHydrated: false,
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true },
    stalenessThresholdMs: 3000
  },
  {
    canonicalId: 'XRP-USDT-SPOT',
    displaySymbol: 'XRP/USDT',
    aliases: ['XRPUSDT', 'XRP/USDT', 'BINANCE:XRPUSDT', 'XRP'],
    exchange: 'binance',
    marketType: 'binance_spot',
    ccxtSymbol: 'XRP/USDT',
    restSymbol: 'XRPUSDT',
    tvSymbol: 'BINANCE:XRPUSDT',
    pricePrecision: 4,
    tickSize: 0.0001,
    minQty: 0.1,
    qtyStep: 0.1,
    minNotional: 5,
    precisionHydrated: false,
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true },
    stalenessThresholdMs: 3000
  },
  {
    canonicalId: 'NIFTY50-IDX',
    displaySymbol: 'NIFTY50',
    aliases: ['NIFTY', 'NIFTY50', 'NIFTY 50', '^NSEI', 'NSE:NIFTY', 'NSE:NIFTY50'],
    exchange: 'nse',
    marketType: 'nse_index',
    ccxtSymbol: '^NSEI',
    restSymbol: '^NSEI',
    tvSymbol: 'NSE:NIFTY',
    pricePrecision: 2,
    tickSize: 0.05,
    minQty: 1,
    qtyStep: 1,
    minNotional: 100,
    precisionHydrated: true,
    timezone: 'Asia/Kolkata',
    sessionHours: { open: '09:15', close: '15:30', is24x7: false },
    stalenessThresholdMs: 5000
  },
  {
    canonicalId: 'BANKNIFTY-IDX',
    displaySymbol: 'BANKNIFTY',
    aliases: ['BANKNIFTY', 'NIFTY BANK', '^NSEBANK', 'NSE:BANKNIFTY'],
    exchange: 'nse',
    marketType: 'nse_index',
    ccxtSymbol: '^NSEBANK',
    restSymbol: '^NSEBANK',
    tvSymbol: 'NSE:BANKNIFTY',
    pricePrecision: 2,
    tickSize: 0.05,
    minQty: 1,
    qtyStep: 1,
    minNotional: 100,
    precisionHydrated: true,
    timezone: 'Asia/Kolkata',
    sessionHours: { open: '09:15', close: '15:30', is24x7: false },
    stalenessThresholdMs: 5000
  },
  {
    canonicalId: 'SENSEX-IDX',
    displaySymbol: 'SENSEX',
    aliases: ['SENSEX', '^BSESN', 'BSE:SENSEX'],
    exchange: 'bse',
    marketType: 'nse_index',
    ccxtSymbol: '^BSESN',
    restSymbol: '^BSESN',
    tvSymbol: 'BSE:SENSEX',
    pricePrecision: 2,
    tickSize: 0.05,
    minQty: 1,
    qtyStep: 1,
    minNotional: 100,
    precisionHydrated: true,
    timezone: 'Asia/Kolkata',
    sessionHours: { open: '09:15', close: '15:30', is24x7: false },
    stalenessThresholdMs: 5000
  },
  {
    canonicalId: 'FINNIFTY-IDX',
    displaySymbol: 'FINNIFTY',
    aliases: ['FINNIFTY', 'NIFTY FIN SERVICE', 'NSE:FINNIFTY'],
    exchange: 'nse',
    marketType: 'nse_index',
    ccxtSymbol: 'FINNIFTY',
    restSymbol: 'FINNIFTY',
    tvSymbol: 'NSE:FINNIFTY',
    pricePrecision: 2,
    tickSize: 0.05,
    minQty: 1,
    qtyStep: 1,
    minNotional: 100,
    precisionHydrated: true,
    timezone: 'Asia/Kolkata',
    sessionHours: { open: '09:15', close: '15:30', is24x7: false },
    stalenessThresholdMs: 5000
  }
];

function precisionFromStep(step: number, fallback = 2): number {
  if (!(step > 0) || !Number.isFinite(step)) return fallback;
  const s = step.toExponential();
  const match = /e-(\d+)$/i.exec(s);
  if (match) return Math.min(8, Number(match[1]));
  const dec = step.toString().split('.')[1];
  return dec ? Math.min(8, dec.length) : 0;
}

/**
 * Resolves any symbol, alias, canonicalId, or TradingView ticker into its canonical instrument.
 */
export function resolveInstrument(rawSymbol: string): CanonicalInstrument {
  const raw = (rawSymbol || 'BTC/USDT').trim().toUpperCase();
  const withoutPrefix = raw.includes(':') ? raw.split(':').pop() || raw : raw;

  for (const inst of INSTRUMENT_REGISTRY) {
    if (
      inst.canonicalId === raw ||
      inst.displaySymbol.toUpperCase() === raw ||
      inst.ccxtSymbol.toUpperCase() === raw ||
      inst.restSymbol.toUpperCase() === raw ||
      inst.tvSymbol.toUpperCase() === raw ||
      inst.aliases.some(a => a.toUpperCase() === raw || a.toUpperCase() === withoutPrefix)
    ) {
      return inst;
    }
  }

  // Fallback dynamic descriptor for unlisted NSE/BSE or Binance spot pairs
  const isIndia = raw.endsWith('.NS') || raw.endsWith('.BO') || raw.startsWith('NSE:') || raw.startsWith('BSE:');
  const cleanPair = withoutPrefix.includes('/')
    ? withoutPrefix
    : withoutPrefix.endsWith('USDT')
      ? `${withoutPrefix.slice(0, -4)}/USDT`
      : `${withoutPrefix}/USDT`;

  return {
    canonicalId: `${cleanPair.replace('/', '-')}-${isIndia ? 'NSE' : 'SPOT'}`,
    displaySymbol: isIndia ? withoutPrefix : cleanPair,
    aliases: [raw, withoutPrefix],
    exchange: isIndia ? 'nse' : 'binance',
    marketType: isIndia ? 'nse_fo' : 'binance_spot',
    ccxtSymbol: isIndia ? withoutPrefix : cleanPair,
    restSymbol: isIndia ? withoutPrefix : cleanPair.replace('/', ''),
    tvSymbol: isIndia ? `NSE:${withoutPrefix.replace(/\.(NS|BO)$/, '')}` : `BINANCE:${cleanPair.replace('/', '')}`,
    pricePrecision: 2,
    tickSize: isIndia ? 0.05 : 0.01,
    minQty: isIndia ? 1 : 0.001,
    qtyStep: isIndia ? 1 : 0.001,
    minNotional: isIndia ? 100 : 5,
    precisionHydrated: false,
    timezone: isIndia ? 'Asia/Kolkata' : 'UTC',
    sessionHours: isIndia
      ? { open: '09:15', close: '15:30', is24x7: false }
      : { open: '00:00', close: '23:59', is24x7: true },
    stalenessThresholdMs: isIndia ? 5000 : 3000
  };
}

export function listCanonicalInstruments(): CanonicalInstrument[] {
  return INSTRUMENT_REGISTRY.map(i => ({ ...i }));
}

/**
 * Hydrates tickSize, pricePrecision, qtyStep, minQty, and minNotional from CCXT loadMarkets()
 * so order quantization and chart formatting match the exchange's live contract spec.
 */
export function hydrateInstrumentFromCcxtMarket(market: any): void {
  if (!market || !market.symbol) return;
  const target = INSTRUMENT_REGISTRY.find(
    i => i.ccxtSymbol.toUpperCase() === String(market.symbol).toUpperCase()
  );
  if (!target) return;

  const tickSize =
    Number(market.precision?.price) > 0 && Number(market.precision?.price) < 1
      ? Number(market.precision.price)
      : Number(market.limits?.price?.min) > 0
        ? Number(market.limits.price.min)
        : target.tickSize;

  const qtyStep =
    Number(market.precision?.amount) > 0 && Number(market.precision?.amount) < 1
      ? Number(market.precision.amount)
      : Number(market.limits?.amount?.min) > 0
        ? Number(market.limits.amount.min)
        : target.qtyStep;

  const minQty = Number(market.limits?.amount?.min) > 0 ? Number(market.limits.amount.min) : target.minQty;
  const minNotional = Number(market.limits?.cost?.min) > 0 ? Number(market.limits.cost.min) : target.minNotional;

  target.tickSize = tickSize;
  target.pricePrecision = precisionFromStep(tickSize, target.pricePrecision);
  target.qtyStep = qtyStep;
  target.minQty = minQty;
  target.minNotional = minNotional;
  target.precisionHydrated = true;
}

export function formatInstrumentPrice(symbol: string, price: number): string {
  if (!Number.isFinite(price)) return '—';
  const inst = resolveInstrument(symbol);
  return price.toFixed(inst.pricePrecision);
}

export interface BinanceTarget {
  restSymbol: string;
  isFuture: boolean;
  ccxtSymbol: string;
  marketSymbol: string;
  instrument: CanonicalInstrument;
}

export function resolveBinanceTarget(symbol: string): BinanceTarget {
  const upper = (symbol || 'BTC/USDT').trim().toUpperCase();
  const inst = resolveInstrument(upper);
  if (inst && inst.restSymbol && inst.ccxtSymbol) {
    return {
      restSymbol: inst.restSymbol,
      isFuture: inst.marketType === 'binance_futures' || upper.includes(':'),
      ccxtSymbol: inst.ccxtSymbol,
      marketSymbol: inst.ccxtSymbol,
      instrument: inst
    };
  }
  const restSymbol = upper.split(':')[0].replace('/', '');
  const ccxtSymbol = upper.includes('/') ? upper : `${restSymbol.replace(/USDT$/, '')}/USDT`;
  return {
    restSymbol,
    isFuture: upper.includes(':'),
    ccxtSymbol,
    marketSymbol: ccxtSymbol,
    instrument: inst
  };
}
