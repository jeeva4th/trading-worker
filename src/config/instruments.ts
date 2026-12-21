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
  dataTicker?: string;
  tvSymbol: string;
  tvBasisNote?: string;
  pricePrecision: number;
  tickSize: number;
  minQty: number;
  qtyStep: number;
  minNotional: number;
  precisionHydrated: boolean;
  precisionSource: 'fallback' | 'ccxt';
  timezone: 'UTC' | 'Asia/Kolkata';
  sessionHours: {
    open: string;
    close: string;
    is24x7: boolean;
    timezone?: string;
    days?: number[];
  };
  stalenessThresholdMs: number;
  staleAfterMs: number;
}

export type Instrument = CanonicalInstrument;

export interface CcxtMarketLike {
  symbol?: string;
  precision?: { price?: number; amount?: number };
  limits?: { price?: { min?: number }; amount?: { min?: number }; cost?: { min?: number } };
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
    precisionSource: 'fallback',
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true, timezone: 'UTC' },
    stalenessThresholdMs: 3000,
    staleAfterMs: 3000
  },
  {
    canonicalId: 'XAU-USDT-PERP',
    displaySymbol: 'XAU/USD',
    aliases: ['XAU', 'XAUUSD', 'XAU/USD', 'XAU/USDT', 'XAUUSDT', 'XAU/USDT:USDT', 'GOLD', 'BINANCE:XAUUSDT.P', 'OANDA:XAUUSD'],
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
    precisionSource: 'fallback',
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true, timezone: 'UTC' },
    stalenessThresholdMs: 3000,
    staleAfterMs: 3000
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
    precisionSource: 'fallback',
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true, timezone: 'UTC' },
    stalenessThresholdMs: 3000,
    staleAfterMs: 3000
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
    precisionSource: 'fallback',
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true, timezone: 'UTC' },
    stalenessThresholdMs: 3000,
    staleAfterMs: 3000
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
    precisionSource: 'fallback',
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true, timezone: 'UTC' },
    stalenessThresholdMs: 3000,
    staleAfterMs: 3000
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
    precisionSource: 'fallback',
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true, timezone: 'UTC' },
    stalenessThresholdMs: 3000,
    staleAfterMs: 3000
  },
  {
    canonicalId: 'NIFTY50-IDX',
    displaySymbol: 'NIFTY50',
    aliases: ['NIFTY', 'NIFTY50', 'NIFTY 50', '^NSEI', 'NSE:NIFTY', 'NSE:NIFTY50'],
    exchange: 'nse',
    marketType: 'nse_index',
    ccxtSymbol: '^NSEI',
    restSymbol: '^NSEI',
    dataTicker: '^NSEI',
    tvSymbol: 'NSE:NIFTY',
    pricePrecision: 2,
    tickSize: 0.05,
    minQty: 1,
    qtyStep: 1,
    minNotional: 100,
    precisionHydrated: true,
    precisionSource: 'fallback',
    timezone: 'Asia/Kolkata',
    sessionHours: { open: '09:15', close: '15:30', is24x7: false, timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5] },
    stalenessThresholdMs: 5000,
    staleAfterMs: 5000
  },
  {
    canonicalId: 'BANKNIFTY-IDX',
    displaySymbol: 'BANKNIFTY',
    aliases: ['BANKNIFTY', 'NIFTY BANK', '^NSEBANK', 'NSE:BANKNIFTY'],
    exchange: 'nse',
    marketType: 'nse_index',
    ccxtSymbol: '^NSEBANK',
    restSymbol: '^NSEBANK',
    dataTicker: '^NSEBANK',
    tvSymbol: 'NSE:BANKNIFTY',
    pricePrecision: 2,
    tickSize: 0.05,
    minQty: 1,
    qtyStep: 1,
    minNotional: 100,
    precisionHydrated: true,
    precisionSource: 'fallback',
    timezone: 'Asia/Kolkata',
    sessionHours: { open: '09:15', close: '15:30', is24x7: false, timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5] },
    stalenessThresholdMs: 5000,
    staleAfterMs: 5000
  },
  {
    canonicalId: 'SENSEX-IDX',
    displaySymbol: 'SENSEX',
    aliases: ['SENSEX', '^BSESN', 'BSE:SENSEX'],
    exchange: 'bse',
    marketType: 'nse_index',
    ccxtSymbol: '^BSESN',
    restSymbol: '^BSESN',
    dataTicker: '^BSESN',
    tvSymbol: 'BSE:SENSEX',
    pricePrecision: 2,
    tickSize: 0.05,
    minQty: 1,
    qtyStep: 1,
    minNotional: 100,
    precisionHydrated: true,
    precisionSource: 'fallback',
    timezone: 'Asia/Kolkata',
    sessionHours: { open: '09:15', close: '15:30', is24x7: false, timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5] },
    stalenessThresholdMs: 5000,
    staleAfterMs: 5000
  },
  {
    canonicalId: 'FINNIFTY-IDX',
    displaySymbol: 'FINNIFTY',
    aliases: ['FINNIFTY', 'NIFTY FIN SERVICE', 'NSE:FINNIFTY'],
    exchange: 'nse',
    marketType: 'nse_index',
    ccxtSymbol: 'FINNIFTY',
    restSymbol: 'FINNIFTY',
    dataTicker: 'NIFTY_FIN_SERVICE.NS',
    tvSymbol: 'NSE:FINNIFTY',
    pricePrecision: 2,
    tickSize: 0.05,
    minQty: 1,
    qtyStep: 1,
    minNotional: 100,
    precisionHydrated: true,
    precisionSource: 'fallback',
    timezone: 'Asia/Kolkata',
    sessionHours: { open: '09:15', close: '15:30', is24x7: false, timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5] },
    stalenessThresholdMs: 5000,
    staleAfterMs: 5000
  },
  {
    canonicalId: 'MIDCPNIFTY-IDX',
    displaySymbol: 'MIDCPNIFTY',
    aliases: ['MIDCPNIFTY', 'NIFTY MID SELECT', 'NSE:MIDCPNIFTY', '^NSEMDCP50'],
    exchange: 'nse',
    marketType: 'nse_index',
    ccxtSymbol: 'MIDCPNIFTY',
    restSymbol: 'MIDCPNIFTY',
    dataTicker: 'NIFTY_MID_SELECT.NS',
    tvSymbol: 'NSE:MIDCPNIFTY',
    pricePrecision: 2,
    tickSize: 0.05,
    minQty: 1,
    qtyStep: 1,
    minNotional: 100,
    precisionHydrated: true,
    precisionSource: 'fallback',
    timezone: 'Asia/Kolkata',
    sessionHours: { open: '09:15', close: '15:30', is24x7: false, timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5] },
    stalenessThresholdMs: 5000,
    staleAfterMs: 5000
  },
  {
    canonicalId: 'INDIAVIX-IDX',
    displaySymbol: 'INDIAVIX',
    aliases: ['INDIAVIX', 'INDIA VIX', '^INDIAVIX', 'NSE:INDIAVIX'],
    exchange: 'nse',
    marketType: 'nse_index',
    ccxtSymbol: '^INDIAVIX',
    restSymbol: '^INDIAVIX',
    dataTicker: '^INDIAVIX',
    tvSymbol: 'NSE:INDIAVIX',
    pricePrecision: 2,
    tickSize: 0.01,
    minQty: 1,
    qtyStep: 1,
    minNotional: 100,
    precisionHydrated: true,
    precisionSource: 'fallback',
    timezone: 'Asia/Kolkata',
    sessionHours: { open: '09:15', close: '15:30', is24x7: false, timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5] },
    stalenessThresholdMs: 5000,
    staleAfterMs: 5000
  }
];

export const INSTRUMENTS: CanonicalInstrument[] = INSTRUMENT_REGISTRY;

function precisionFromStep(step: number, fallback = 2): number {
  if (!(step > 0) || !Number.isFinite(step)) return fallback;
  const s = step.toExponential();
  const match = /e-(\d+)$/i.exec(s);
  if (match) return Math.min(8, Number(match[1]));
  const dec = step.toString().split('.')[1];
  return dec ? Math.min(8, dec.length) : 0;
}

const VALID_SYMBOL_RE = /^[A-Z0-9._:/^-]+$/;

/**
 * Resolves any symbol, alias, canonicalId, or TradingView ticker into its canonical instrument.
 * Returns `null` for syntactically invalid symbols (spaces, illegal punctuation, empty strings).
 */
export function resolveInstrument(rawSymbol: string): CanonicalInstrument | null {
  if (typeof rawSymbol !== 'string') return null;
  const raw = rawSymbol.trim().toUpperCase();
  if (!raw || !VALID_SYMBOL_RE.test(raw)) return null;

  // Distinguish venue prefix (`NSE:TCS`, `BINANCE:BTCUSDT`) from CCXT perp settle suffix (`BTC/USDT:USDT`).
  const isSettleSuffix = raw.includes('/') && raw.includes(':');
  const venuePrefix = !isSettleSuffix && raw.includes(':') ? raw.split(':')[0] : '';
  const withoutPrefix = !isSettleSuffix && raw.includes(':') ? raw.split(':').slice(1).join(':') : raw;

  for (const inst of INSTRUMENT_REGISTRY) {
    if (
      inst.canonicalId === raw ||
      inst.displaySymbol.toUpperCase() === raw ||
      inst.ccxtSymbol.toUpperCase() === raw ||
      inst.restSymbol.toUpperCase() === raw ||
      inst.tvSymbol.toUpperCase() === raw ||
      inst.aliases.some(a => a.toUpperCase() === raw || (!isSettleSuffix && a.toUpperCase() === withoutPrefix))
    ) {
      return inst;
    }
  }

  // Dynamic descriptor for unlisted NSE/BSE equities or Binance spot/futures pairs
  const isBse = raw.endsWith('.BO') || venuePrefix === 'BSE';
  const isIndia = isBse || raw.endsWith('.NS') || venuePrefix === 'NSE' || raw.startsWith('^');
  if (isIndia) {
    const baseTicker = withoutPrefix.replace(/\.(NS|BO)$/, '');
    const exch = isBse ? 'bse' : 'nse';
    const dataTicker = baseTicker.startsWith('^')
      ? baseTicker
      : `${baseTicker}.${isBse ? 'BO' : 'NS'}`;
    return {
      canonicalId: `${baseTicker}-${exch.toUpperCase()}`,
      displaySymbol: withoutPrefix,
      aliases: [raw, withoutPrefix, baseTicker],
      exchange: exch,
      marketType: 'nse_fo',
      ccxtSymbol: withoutPrefix,
      restSymbol: baseTicker,
      dataTicker,
      tvSymbol: `${exch.toUpperCase()}:${baseTicker}`,
      pricePrecision: 2,
      tickSize: 0.05,
      minQty: 1,
      qtyStep: 1,
      minNotional: 100,
      precisionHydrated: false,
      precisionSource: 'fallback',
      timezone: 'Asia/Kolkata',
      sessionHours: { open: '09:15', close: '15:30', is24x7: false, timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5] },
      stalenessThresholdMs: 5000,
      staleAfterMs: 5000
    };
  }

  const isFuture = isSettleSuffix || withoutPrefix.endsWith('.P');
  const cleanCore = withoutPrefix.replace(/\.P$/, '').split(':')[0];
  const cleanPair = cleanCore.includes('/')
    ? cleanCore
    : cleanCore.endsWith('USDT')
      ? `${cleanCore.slice(0, -4)}/USDT`
      : `${cleanCore}/USDT`;
  const restSymbol = cleanPair.replace('/', '');
  const ccxtSymbol = isFuture ? `${cleanPair}:USDT` : cleanPair;

  return {
    canonicalId: `${restSymbol}-${isFuture ? 'PERP' : 'SPOT'}`,
    displaySymbol: cleanPair,
    aliases: [raw, cleanPair, restSymbol],
    exchange: 'binance',
    marketType: isFuture ? 'binance_futures' : 'binance_spot',
    ccxtSymbol,
    restSymbol,
    tvSymbol: isFuture ? `BINANCE:${restSymbol}.P` : `BINANCE:${restSymbol}`,
    pricePrecision: 2,
    tickSize: 0.01,
    minQty: 0.001,
    qtyStep: 0.001,
    minNotional: 5,
    precisionHydrated: false,
    precisionSource: 'fallback',
    timezone: 'UTC',
    sessionHours: { open: '00:00', close: '23:59', is24x7: true, timezone: 'UTC' },
    stalenessThresholdMs: 3000,
    staleAfterMs: 3000
  };
}

export function listCanonicalInstruments(): CanonicalInstrument[] {
  return INSTRUMENT_REGISTRY.map(i => ({ ...i }));
}

export function alignCandleOpenSec(inst: CanonicalInstrument, timeframeSec: number, epochSec: number): number {
  if (timeframeSec <= 0) return epochSec;
  if (inst.timezone !== 'Asia/Kolkata') {
    return Math.floor(epochSec / timeframeSec) * timeframeSec;
  }
  const IST_OFFSET = 5.5 * 3600;
  const istSec = epochSec + IST_OFFSET;
  if (timeframeSec >= 86400) {
    return Math.floor(istSec / 86400) * 86400 - IST_OFFSET;
  }
  const dayStartIst = Math.floor(istSec / 86400) * 86400;
  const sessionOpenIst = dayStartIst + (9 * 3600 + 15 * 60);
  if (istSec < sessionOpenIst) return sessionOpenIst - IST_OFFSET;
  const elapsed = istSec - sessionOpenIst;
  return sessionOpenIst + Math.floor(elapsed / timeframeSec) * timeframeSec - IST_OFFSET;
}

export function isSessionOpen(inst: CanonicalInstrument, date: Date = new Date()): boolean {
  const s = inst.sessionHours;
  if (s.is24x7 || s.open === '24/7') return true;
  const tz = s.timezone || inst.timezone || 'UTC';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(date);
  const get = (t: string) => parts.find(p => p.type === t)?.value || '';
  const weekdayMap: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  const day = weekdayMap[get('weekday')] || 0;
  const allowedDays = s.days ?? [1, 2, 3, 4, 5];
  if (!allowedDays.includes(day)) return false;
  const mins = Number(get('hour')) * 60 + Number(get('minute'));
  const [oh, om] = s.open.split(':').map(Number);
  const [ch, cm] = s.close.split(':').map(Number);
  return mins >= oh * 60 + om && mins < ch * 60 + cm;
}

/**
 * Hydrates tickSize, pricePrecision, qtyStep, minQty, and minNotional from CCXT loadMarkets()
 * supporting both tick-size (`0.0001`) and integer decimal-places (`2`) modes.
 */
export function hydrateInstrumentFromCcxtMarket(market: CcxtMarketLike | null | undefined): boolean {
  if (!market || !market.symbol) return false;
  const target = INSTRUMENT_REGISTRY.find(
    i => i.ccxtSymbol.toUpperCase() === String(market.symbol).toUpperCase()
  );
  if (!target) return false;

  const p = market.precision?.price;
  if (typeof p === 'number' && Number.isFinite(p) && p > 0) {
    if (p < 1) {
      target.tickSize = p;
      target.pricePrecision = precisionFromStep(p, target.pricePrecision);
    } else if (Number.isInteger(p)) {
      target.pricePrecision = Math.min(8, p);
      target.tickSize = Number(Math.pow(10, -p).toFixed(Math.min(8, p)));
    }
  } else if (Number(market.limits?.price?.min) > 0) {
    target.tickSize = Number(market.limits!.price!.min);
    target.pricePrecision = precisionFromStep(target.tickSize, target.pricePrecision);
  }

  const a = market.precision?.amount;
  if (typeof a === 'number' && Number.isFinite(a) && a > 0) {
    if (a < 1) {
      target.qtyStep = a;
    } else if (Number.isInteger(a)) {
      target.qtyStep = Number(Math.pow(10, -a).toFixed(Math.min(8, a)));
    }
  } else if (Number(market.limits?.amount?.min) > 0) {
    target.qtyStep = Number(market.limits!.amount!.min);
  }

  if (Number(market.limits?.amount?.min) > 0) target.minQty = Number(market.limits!.amount!.min);
  if (Number(market.limits?.cost?.min) > 0) target.minNotional = Number(market.limits!.cost!.min);
  target.precisionHydrated = true;
  target.precisionSource = 'ccxt';
  return true;
}

export function applyCcxtMarkets(markets: Record<string, CcxtMarketLike> | null | undefined): number {
  if (!markets || typeof markets !== 'object') return 0;
  let hydrated = 0;
  for (const inst of INSTRUMENT_REGISTRY) {
    if (!inst.ccxtSymbol) continue;
    const m = markets[inst.ccxtSymbol];
    if (!m) continue;
    if (hydrateInstrumentFromCcxtMarket({ ...m, symbol: inst.ccxtSymbol })) {
      hydrated += 1;
    }
  }
  return hydrated;
}

export function formatInstrumentPrice(symbolOrInst: string | CanonicalInstrument, price: number): string {
  if (!Number.isFinite(price)) return '—';
  const inst = typeof symbolOrInst === 'string' ? resolveInstrument(symbolOrInst) : symbolOrInst;
  return price.toFixed(inst ? inst.pricePrecision : 2);
}

export interface BinanceTarget {
  restSymbol: string;
  isFuture: boolean;
  ccxtSymbol: string;
  marketSymbol: string;
  instrument: CanonicalInstrument | null;
}

export function resolveBinanceTarget(symbol: string): BinanceTarget {
  const upper = (symbol || 'BTC/USDT').trim().toUpperCase();
  const inst = resolveInstrument(upper);
  if (inst && inst.restSymbol && inst.ccxtSymbol) {
    return {
      restSymbol: inst.restSymbol,
      isFuture: inst.marketType === 'binance_futures' || (upper.includes('/') && upper.includes(':')),
      ccxtSymbol: inst.ccxtSymbol,
      marketSymbol: inst.ccxtSymbol,
      instrument: inst
    };
  }
  const restSymbol = upper.split(':')[0].replace('/', '');
  const isFuture = upper.includes('/') && upper.includes(':');
  const ccxtSymbol = upper.includes('/') ? upper : `${restSymbol.replace(/USDT$/, '')}/USDT`;
  return {
    restSymbol,
    isFuture,
    ccxtSymbol,
    marketSymbol: ccxtSymbol,
    instrument: inst
  };
}
