/**
 * Canonical Instrument Registry — single source of truth for every tradable
 * asset in AetherQuant (backend connectors/engine + web terminal).
 *
 * Rules:
 * - `tvSymbol` MUST be the same venue + contract type as data/execution.
 *   Gold executes Binance Futures XAU/USDT:USDT, so its chart symbol is the
 *   Binance perp (BINANCE:XAUUSDT.P), never OANDA:XAUUSD (spot CFD, different
 *   feed, different wicks). If a reference chart ever differs from the
 *   execution venue, set `basisBadge: true` and explain in `basisNote` so the
 *   UI shows an explicit basis-delta badge instead of silently diverging.
 * - `pricePrecision` / `tickSize` / `minQty` / `qtyStep` start as clearly
 *   marked fallbacks (`precisionSource: 'fallback'`) and are hydrated from
 *   CCXT `loadMarkets()` on boot via `hydrateInstrumentsFromCcxt()`. Fallback
 *   values are display defaults, never presented as exchange truth.
 * - Sessions: crypto/gold-perp = UTC 24/7; NSE/BSE = Asia/Kolkata
 *   09:15–15:30 IST so intraday candle boundaries match TradingView.
 */

export type MarketType =
  | 'binance_futures'
  | 'binance_spot'
  | 'nse_index'
  | 'bse_index'
  | 'nse_equity'
  | 'bse_equity'
  | 'solana_dex';

export interface SessionHours {
  timezone: string;
  /** 'HH:MM' local open, or '24/7' */
  open: string;
  /** 'HH:MM' local close, or '24/7' */
  close: string;
  /** ISO weekdays 1=Mon..7=Sun; omitted = every day */
  days?: number[];
}

export interface Instrument {
  canonicalId: string;
  displayName: string;
  /** Every legacy spelling the codebase/UI may pass in. */
  aliases: string[];
  exchange: string;
  marketType: MarketType;
  /** Exact CCXT market symbol, null when CCXT is not the data source. */
  ccxtSymbol: string | null;
  /** Binance REST/WS symbol (e.g. XAUUSDT), null for non-Binance. */
  restSymbol: string | null;
  /** TradingView symbol, same venue/contract as execution. */
  tvSymbol: string;
  /** True when tvSymbol is a reference feed that differs from execution. */
  basisBadge: boolean;
  basisNote?: string;
  pricePrecision: number;
  tickSize: number;
  minQty: number;
  qtyStep: number;
  precisionSource: 'fallback' | 'ccxt';
  timezone: string;
  sessionHours: SessionHours;
  currency: string;
  /** Feed is stale after this many ms without a tick. */
  staleAfterMs: number;
  /** Non-CCXT data source ticker (e.g. Yahoo for NSE indices). */
  dataTicker?: string;
}

const CRYPTO_SESSION: SessionHours = { timezone: 'UTC', open: '24/7', close: '24/7' };
const IST_SESSION: SessionHours = {
  timezone: 'Asia/Kolkata',
  open: '09:15',
  close: '15:30',
  days: [1, 2, 3, 4, 5]
};

function binanceSpot(base: string, pricePrecision: number, tickSize: number, qtyStep: number): Instrument {
  return {
    canonicalId: `${base}-USDT-SPOT`,
    displayName: `${base}/USDT`,
    aliases: [`${base}/USDT`, `${base}USDT`],
    exchange: 'binance',
    marketType: 'binance_spot',
    ccxtSymbol: `${base}/USDT`,
    restSymbol: `${base}USDT`,
    tvSymbol: `BINANCE:${base}USDT`,
    basisBadge: false,
    pricePrecision,
    tickSize,
    minQty: qtyStep,
    qtyStep,
    precisionSource: 'fallback',
    timezone: 'UTC',
    sessionHours: CRYPTO_SESSION,
    currency: 'USDT',
    staleAfterMs: 3000
  };
}

function indiaIndex(
  canonicalId: string,
  symbol: string,
  displayName: string,
  tvSymbol: string,
  yahooTicker: string,
  exchange: 'NSE' | 'BSE',
  aliases: string[]
): Instrument {
  return {
    canonicalId,
    displayName,
    aliases: [symbol, ...aliases],
    exchange: exchange.toLowerCase(),
    marketType: exchange === 'NSE' ? 'nse_index' : 'bse_index',
    ccxtSymbol: null,
    restSymbol: null,
    tvSymbol,
    basisBadge: false,
    pricePrecision: 2,
    tickSize: 0.05,
    minQty: 1,
    qtyStep: 1,
    precisionSource: 'fallback',
    timezone: 'Asia/Kolkata',
    sessionHours: IST_SESSION,
    currency: 'INR',
    staleAfterMs: 5000,
    dataTicker: yahooTicker
  };
}

export const INSTRUMENTS: Instrument[] = [
  {
    canonicalId: 'XAU-USDT-PERP',
    displayName: 'Gold / USDT Perp',
    aliases: ['XAU/USD', 'XAUUSD', 'XAU/USDT', 'XAUUSDT', 'XAU/USDT:USDT', 'GOLD'],
    exchange: 'binance',
    marketType: 'binance_futures',
    ccxtSymbol: 'XAU/USDT:USDT',
    restSymbol: 'XAUUSDT',
    // Execution/data = Binance Futures perp. TV perp suffix is `.P`.
    // NEVER OANDA:XAUUSD here — that is a different venue/feed.
    tvSymbol: 'BINANCE:XAUUSDT.P',
    basisBadge: false,
    pricePrecision: 2,
    tickSize: 0.01,
    minQty: 0.001,
    qtyStep: 0.001,
    precisionSource: 'fallback',
    timezone: 'UTC',
    sessionHours: CRYPTO_SESSION,
    currency: 'USDT',
    staleAfterMs: 3000
  },
  binanceSpot('BTC', 2, 0.01, 0.00001),
  binanceSpot('ETH', 2, 0.01, 0.0001),
  binanceSpot('SOL', 2, 0.01, 0.001),
  binanceSpot('BNB', 2, 0.01, 0.001),
  binanceSpot('XRP', 4, 0.0001, 0.1),
  binanceSpot('DOGE', 5, 0.00001, 1),
  {
    canonicalId: 'BTC-USDT-PERP',
    displayName: 'BTC/USDT Perp',
    aliases: ['BTC/USDT:USDT'],
    exchange: 'binance',
    marketType: 'binance_futures',
    ccxtSymbol: 'BTC/USDT:USDT',
    restSymbol: 'BTCUSDT',
    tvSymbol: 'BINANCE:BTCUSDT.P',
    basisBadge: false,
    pricePrecision: 1,
    tickSize: 0.1,
    minQty: 0.001,
    qtyStep: 0.001,
    precisionSource: 'fallback',
    timezone: 'UTC',
    sessionHours: CRYPTO_SESSION,
    currency: 'USDT',
    staleAfterMs: 3000
  },
  indiaIndex('NIFTY50-IDX', 'NIFTY50', 'NIFTY 50', 'NSE:NIFTY', '^NSEI', 'NSE', ['NIFTY', 'NIFTY 50', '^NSEI', 'NSEI']),
  indiaIndex('BANKNIFTY-IDX', 'BANKNIFTY', 'BANK NIFTY', 'NSE:BANKNIFTY', '^NSEBANK', 'NSE', ['NIFTYBANK', 'BANK NIFTY', '^NSEBANK', 'NSEBANK']),
  indiaIndex('SENSEX-IDX', 'SENSEX', 'BSE SENSEX', 'BSE:SENSEX', '^BSESN', 'BSE', ['BSESENSEX', '^BSESN', 'BSESN']),
  indiaIndex('FINNIFTY-IDX', 'FINNIFTY', 'FIN NIFTY', 'NSE:CNXFINANCE', 'NIFTY_FIN_SERVICE.NS', 'NSE', ['CNXFINANCE', 'NIFTY_FIN_SERVICE.NS']),
  indiaIndex('MIDCPNIFTY-IDX', 'MIDCPNIFTY', 'MIDCAP NIFTY', 'NSE:MIDCPNIFTY', '^NSEMDCP50', 'NSE', ['^NSEMDCP50']),
  indiaIndex('INDIAVIX-IDX', 'INDIAVIX', 'INDIA VIX', 'NSE:INDIAVIX', '^INDIAVIX', 'NSE', ['INDIA VIX', '^INDIAVIX'])
];

/** Template for dynamic Solana DEX pools (mint-address based, no fixed symbol). */
export const SOLANA_DEX_TEMPLATE: Instrument = {
  canonicalId: 'SOLANA-DEX-POOL',
  displayName: 'Solana DEX Pool',
  aliases: [],
  exchange: 'solana',
  marketType: 'solana_dex',
  ccxtSymbol: null,
  restSymbol: null,
  tvSymbol: '',
  basisBadge: true,
  basisNote: 'DEX pool price (DexScreener/GeckoTerminal); no TradingView venue equivalent.',
  pricePrecision: 8,
  tickSize: 0,
  minQty: 0,
  qtyStep: 0,
  precisionSource: 'fallback',
  timezone: 'UTC',
  sessionHours: CRYPTO_SESSION,
  currency: 'USD',
  staleAfterMs: 10000
};

const ALIAS_INDEX = new Map<string, Instrument>();
for (const inst of INSTRUMENTS) {
  ALIAS_INDEX.set(inst.canonicalId.toUpperCase(), inst);
  for (const alias of inst.aliases) ALIAS_INDEX.set(alias.toUpperCase(), inst);
}

function synthesizeIndiaEquity(upper: string): Instrument | null {
  let base: string | null = null;
  let exchange: 'NSE' | 'BSE' = 'NSE';
  if (upper.endsWith('.NS')) { base = upper.slice(0, -3); exchange = 'NSE'; }
  else if (upper.endsWith('.BO')) { base = upper.slice(0, -3); exchange = 'BSE'; }
  else if (upper.startsWith('NSE:')) { base = upper.slice(4); exchange = 'NSE'; }
  else if (upper.startsWith('BSE:')) { base = upper.slice(4); exchange = 'BSE'; }
  if (!base) return null;
  return {
    canonicalId: `${base}-${exchange}`,
    displayName: `${base} (${exchange})`,
    aliases: [upper],
    exchange: exchange.toLowerCase(),
    marketType: exchange === 'NSE' ? 'nse_equity' : 'bse_equity',
    ccxtSymbol: null,
    restSymbol: null,
    tvSymbol: `${exchange}:${base}`,
    basisBadge: false,
    pricePrecision: 2,
    tickSize: 0.05,
    minQty: 1,
    qtyStep: 1,
    precisionSource: 'fallback',
    timezone: 'Asia/Kolkata',
    sessionHours: IST_SESSION,
    currency: 'INR',
    staleAfterMs: 5000,
    dataTicker: `${base}.${exchange === 'NSE' ? 'NS' : 'BO'}`
  };
}

function synthesizeBinancePair(upper: string): Instrument | null {
  // Generic CCXT forms the connectors already accept: BASE/QUOTE (spot) and
  // BASE/QUOTE:QUOTE (futures perp). Synthesized entries are flagged fallback.
  const perp = upper.match(/^([A-Z0-9]+)\/([A-Z0-9]+):([A-Z0-9]+)$/);
  if (perp) {
    const [, base, quote] = perp;
    return {
      canonicalId: `${base}-${quote}-PERP`,
      displayName: `${base}/${quote} Perp`,
      aliases: [upper],
      exchange: 'binance',
      marketType: 'binance_futures',
      ccxtSymbol: upper,
      restSymbol: `${base}${quote}`,
      tvSymbol: `BINANCE:${base}${quote}.P`,
      basisBadge: false,
      pricePrecision: 4,
      tickSize: 0.0001,
      minQty: 0,
      qtyStep: 0,
      precisionSource: 'fallback',
      timezone: 'UTC',
      sessionHours: CRYPTO_SESSION,
      currency: quote,
      staleAfterMs: 3000
    };
  }
  const spot = upper.match(/^([A-Z0-9]+)\/([A-Z0-9]+)$/);
  if (spot) {
    const [, base, quote] = spot;
    return {
      canonicalId: `${base}-${quote}-SPOT`,
      displayName: `${base}/${quote}`,
      aliases: [upper],
      exchange: 'binance',
      marketType: 'binance_spot',
      ccxtSymbol: upper,
      restSymbol: `${base}${quote}`,
      tvSymbol: `BINANCE:${base}${quote}`,
      basisBadge: false,
      pricePrecision: 4,
      tickSize: 0.0001,
      minQty: 0,
      qtyStep: 0,
      precisionSource: 'fallback',
      timezone: 'UTC',
      sessionHours: CRYPTO_SESSION,
      currency: quote,
      staleAfterMs: 3000
    };
  }
  return null;
}

/** Resolve any legacy spelling to its canonical instrument, or null. */
export function resolveInstrument(input: string): Instrument | null {
  if (!input) return null;
  const upper = input.trim().toUpperCase();
  return ALIAS_INDEX.get(upper) ?? synthesizeIndiaEquity(upper) ?? synthesizeBinancePair(upper);
}

export interface BinanceTarget {
  restSymbol: string;
  isFuture: boolean;
  ccxtSymbol: string;
  instrument: Instrument;
}

/**
 * Behavior-identical replacement for the three duplicated symbol-mapping
 * functions that lived in exchange.ts / wsStream.ts / orderFlowConnector.ts:
 * XAU aliases -> Binance Futures XAUUSDT; `BASE/QUOTE:QUOTE` -> futures;
 * anything else -> spot with '/' stripped.
 */
export function resolveBinanceTarget(symbol: string): BinanceTarget {
  const upper = symbol.trim().toUpperCase();
  const inst = resolveInstrument(upper);
  if (inst && inst.restSymbol && inst.ccxtSymbol) {
    return {
      restSymbol: inst.restSymbol,
      isFuture: inst.marketType === 'binance_futures',
      ccxtSymbol: inst.ccxtSymbol,
      instrument: inst
    };
  }
  if (upper.includes(':')) {
    return {
      restSymbol: upper.split(':')[0].replace('/', ''),
      isFuture: true,
      ccxtSymbol: upper,
      instrument: inst ?? synthesizeBinancePair(upper)!
    };
  }
  return {
    restSymbol: upper.replace('/', ''),
    isFuture: false,
    ccxtSymbol: upper,
    instrument: inst ?? synthesizeBinancePair(upper) ?? binanceSpot(upper.replace('/', ''), 4, 0.0001, 0)
  };
}

export function isIndianInstrument(inst: Instrument): boolean {
  return inst.timezone === 'Asia/Kolkata';
}

/** Format a price strictly with the instrument's pricePrecision. */
export function formatInstrumentPrice(inst: Instrument, value: number): string {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', {
    minimumFractionDigits: inst.pricePrecision,
    maximumFractionDigits: inst.pricePrecision
  });
}

/**
 * Candle-open alignment (epoch seconds) matching TradingView:
 * crypto/perp boundaries are UTC epoch multiples; NSE intraday boundaries are
 * anchored to the 09:15 IST session open, daily bars to IST midnight.
 */
export function alignCandleOpenSec(inst: Instrument, timeframeSec: number, epochSec: number): number {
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

/** Is the instrument's session open at `date`? (24/7 markets always open.) */
export function isSessionOpen(inst: Instrument, date: Date = new Date()): boolean {
  const s = inst.sessionHours;
  if (s.open === '24/7') return true;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: s.timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(date);
  const get = (t: string) => parts.find(p => p.type === t)?.value || '';
  const weekdayMap: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  const day = weekdayMap[get('weekday')] || 0;
  if (s.days && !s.days.includes(day)) return false;
  const mins = Number(get('hour')) * 60 + Number(get('minute'));
  const [oh, om] = s.open.split(':').map(Number);
  const [ch, cm] = s.close.split(':').map(Number);
  return mins >= oh * 60 + om && mins < ch * 60 + cm;
}

interface CcxtMarketLike {
  symbol?: string;
  precision?: { price?: number; amount?: number };
  limits?: { amount?: { min?: number } };
}

function decimalsFromTick(tick: number): number {
  if (!(tick > 0)) return 0;
  return Math.min(12, Math.max(0, Math.round(-Math.log10(tick))));
}

/**
 * Hydrate precision/tick/qty from CCXT markets. CCXT Binance uses TICK_SIZE
 * precision mode: `precision.price` is the tick itself (e.g. 0.01); in
 * DECIMAL_PLACES mode it is an integer count. Handle both. Never throws;
 * returns how many instruments were hydrated. Boot must not block on this.
 */
export function applyCcxtMarkets(markets: Record<string, CcxtMarketLike> | null | undefined): number {
  if (!markets) return 0;
  let hydrated = 0;
  for (const inst of INSTRUMENTS) {
    if (!inst.ccxtSymbol) continue;
    const m = markets[inst.ccxtSymbol];
    if (!m) continue;
    const p = m.precision?.price;
    if (typeof p === 'number' && Number.isFinite(p) && p > 0) {
      if (p < 1) {
        inst.tickSize = p;
        inst.pricePrecision = decimalsFromTick(p);
      } else if (Number.isInteger(p)) {
        inst.pricePrecision = p;
        inst.tickSize = Math.pow(10, -p);
      }
    }
    const a = m.precision?.amount;
    if (typeof a === 'number' && Number.isFinite(a) && a > 0) {
      inst.qtyStep = a < 1 ? a : Math.pow(10, -a);
    }
    const min = m.limits?.amount?.min;
    if (typeof min === 'number' && Number.isFinite(min) && min > 0) inst.minQty = min;
    inst.precisionSource = 'ccxt';
    hydrated += 1;
  }
  return hydrated;
}

export async function hydrateInstrumentsFromCcxt(
  loadMarkets: () => Promise<Record<string, CcxtMarketLike>>,
  timeoutMs = 8000
): Promise<number> {
  try {
    const markets = await Promise.race([
      loadMarkets(),
      new Promise<null>(resolve => setTimeout(() => resolve(null), timeoutMs))
    ]);
    return applyCcxtMarkets(markets as Record<string, CcxtMarketLike> | null);
  } catch {
    return 0; // offline boot: fallbacks stay, clearly flagged
  }
}

/** Public JSON view served to the web terminal (GET /api/instruments). */
export function instrumentsPublicJson(): { instruments: Instrument[]; dexTemplate: Instrument } {
  return { instruments: INSTRUMENTS, dexTemplate: SOLANA_DEX_TEMPLATE };
}
