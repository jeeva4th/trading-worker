export interface NormalizedDexPool {
  poolAddress: string;
  dexId: string;
  side: 'base' | 'quote';
  baseSymbol: string | null;
  baseName: string | null;
  quoteAddress: string | null;
  quoteSymbol: string | null;
  priceUsd: number | null;
  priceNative: number | null;
  liquidityUsd: number | null;
  liquidityBase: number | null;
  liquidityQuote: number | null;
  volume24hUsd: number | null;
  txCount24h: number | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  createdAtMs: number | null;
  m5: {
    buys: number;
    sells: number;
    txs: number;
    volumeUsd: number;
    priceChangePct: number | null;
  } | null;
  socials: {
    twitter: boolean;
    telegram: boolean;
    website: boolean;
  };
  source: 'dexscreener' | 'geckoterminal' | 'dexscreener+geckoterminal';
}

export interface AggregatedMarketSummary {
  mint: string;
  primaryPool: NormalizedDexPool | null;
  pools: NormalizedDexPool[];
  priceUsd: number | null;
  liquidityTotalUsd: number | null;
  liquidityPoolCount: number;
  volume24hUsd: number | null;
  volumePoolCount: number;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  capBasis: 'fixed_supply' | 'reported' | null;
  firstPoolCreatedAtMs: number | null;
  buyPressure5mPct: number | null;
}

export interface RadarTokenItem {
  mint: string;
  symbol: string;
  name: string;
  dexId: string;
  priceUsd: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  priceChange5m: number | null;
  priceChange1h: number | null;
  buys5m: number;
  sells5m: number;
  pairAddress: string;
  url: string;
}

const MIN_QUALIFYING_LIQ_USD = 1000;

function toPositiveNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function toNonNegNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function stripNetworkPrefix(id: unknown): string {
  return typeof id === 'string' ? id.replace(/^solana_/, '') : '';
}

function parseSideSymbol(pairName: string | undefined, idx: 0 | 1): string | null {
  if (!pairName) return null;
  const parts = String(pairName).split(' / ');
  const raw = (parts[idx] || '').replace(/\s+\d+(\.\d+)?%$/, '').trim();
  return raw || null;
}

export function normalizeDexScreenerPair(pair: any, mint: string): NormalizedDexPool | null {
  if (!pair || !pair.baseToken || pair.baseToken.address !== mint || !pair.pairAddress) {
    return null;
  }

  const priceUsd = toPositiveNum(pair.priceUsd);
  const priced = priceUsd !== null;
  const liq = pair.liquidity || {};
  const tx24 = pair.txns?.h24;
  const buys24 = toNonNegNum(tx24?.buys);
  const sells24 = toNonNegNum(tx24?.sells);
  const txCount24h = buys24 !== null || sells24 !== null ? (buys24 || 0) + (sells24 || 0) : null;

  const m5Tx = pair.txns?.m5;
  const m5Buys = toNonNegNum(m5Tx?.buys);
  const m5Sells = toNonNegNum(m5Tx?.sells);

  const socialsInfo = pair.info || {};
  const socialArr = Array.isArray(socialsInfo.socials) ? socialsInfo.socials : [];
  const websiteArr = Array.isArray(socialsInfo.websites) ? socialsInfo.websites : [];

  return {
    poolAddress: pair.pairAddress,
    dexId: pair.dexId || '',
    side: 'base',
    baseSymbol: pair.baseToken.symbol || null,
    baseName: pair.baseToken.name || null,
    quoteAddress: pair.quoteToken?.address || null,
    quoteSymbol: pair.quoteToken?.symbol || null,
    priceUsd,
    priceNative: toPositiveNum(pair.priceNative),
    liquidityUsd: priced ? toPositiveNum(liq.usd) : null,
    liquidityBase: toNonNegNum(liq.base),
    liquidityQuote: toNonNegNum(liq.quote),
    volume24hUsd: priced ? toNonNegNum(pair.volume?.h24) : null,
    txCount24h,
    marketCapUsd: priced ? toPositiveNum(pair.marketCap) : null,
    fdvUsd: priced ? toPositiveNum(pair.fdv) : null,
    createdAtMs: toPositiveNum(pair.pairCreatedAt),
    m5: m5Buys !== null || m5Sells !== null
      ? {
          buys: m5Buys || 0,
          sells: m5Sells || 0,
          txs: (m5Buys || 0) + (m5Sells || 0),
          volumeUsd: toNonNegNum(pair.volume?.m5) || 0,
          priceChangePct: Number.isFinite(Number(pair.priceChange?.m5)) ? Number(pair.priceChange.m5) : null
        }
      : null,
    socials: {
      twitter: socialArr.some((s: any) => /twitter|^x$/i.test(String(s.type || s.platform || '')) || /x\.com|twitter\.com/.test(String(s.url || ''))),
      telegram: socialArr.some((s: any) => /telegram/i.test(String(s.type || s.platform || '')) || /t\.me\//.test(String(s.url || ''))),
      website: websiteArr.some((w: any) => Boolean(w?.url))
    },
    source: 'dexscreener'
  };
}

export function normalizeGeckoPool(pool: any, mint: string): NormalizedDexPool | null {
  const attrs = pool?.attributes || {};
  const rel = pool?.relationships || {};
  const baseId = stripNetworkPrefix(rel.base_token?.data?.id);
  const quoteId = stripNetworkPrefix(rel.quote_token?.data?.id);
  const side: 'base' | 'quote' | null = baseId === mint ? 'base' : quoteId === mint ? 'quote' : null;
  if (!side || !attrs.address) return null;

  const isBase = side === 'base';
  const tx24 = attrs.transactions?.h24;
  const buys24 = toNonNegNum(tx24?.buys);
  const sells24 = toNonNegNum(tx24?.sells);
  const txCount24h = buys24 !== null || sells24 !== null ? (buys24 || 0) + (sells24 || 0) : null;

  return {
    poolAddress: attrs.address,
    dexId: rel.dex?.data?.id || '',
    side,
    baseSymbol: parseSideSymbol(attrs.name, isBase ? 0 : 1),
    baseName: null,
    quoteAddress: isBase ? (quoteId || null) : (baseId || null),
    quoteSymbol: parseSideSymbol(attrs.name, isBase ? 1 : 0),
    priceUsd: toPositiveNum(isBase ? attrs.base_token_price_usd : attrs.quote_token_price_usd),
    priceNative: toPositiveNum(isBase ? attrs.base_token_price_quote_token : attrs.quote_token_price_base_token),
    liquidityUsd: toPositiveNum(attrs.reserve_in_usd),
    liquidityBase: null,
    liquidityQuote: null,
    volume24hUsd: toNonNegNum(attrs.volume_usd?.h24),
    txCount24h,
    marketCapUsd: isBase ? toPositiveNum(attrs.market_cap_usd) : null,
    fdvUsd: isBase ? toPositiveNum(attrs.fdv_usd) : null,
    createdAtMs: toPositiveNum(Date.parse(attrs.pool_created_at)),
    m5: null,
    socials: { twitter: false, telegram: false, website: false },
    source: 'geckoterminal'
  };
}

export function mergeDexPools(dexPools: NormalizedDexPool[], geckoPools: NormalizedDexPool[]): NormalizedDexPool[] {
  const byAddr = new Map<string, NormalizedDexPool>();
  for (const p of dexPools) {
    if (p && !byAddr.has(p.poolAddress)) {
      byAddr.set(p.poolAddress, { ...p });
    }
  }

  const fillKeys: (keyof NormalizedDexPool)[] = [
    'priceUsd', 'priceNative', 'liquidityUsd', 'liquidityBase', 'liquidityQuote',
    'volume24hUsd', 'txCount24h', 'marketCapUsd', 'fdvUsd', 'createdAtMs',
    'quoteAddress', 'quoteSymbol', 'baseSymbol', 'baseName'
  ];

  for (const g of geckoPools) {
    const existing = byAddr.get(g.poolAddress);
    if (!existing) {
      byAddr.set(g.poolAddress, { ...g });
      continue;
    }
    if (existing.side !== g.side) continue;
    let filled = false;
    for (const k of fillKeys) {
      if (existing[k] === null && g[k] !== null) {
        (existing as any)[k] = g[k];
        filled = true;
      }
    }
    if (!existing.dexId && g.dexId) existing.dexId = g.dexId;
    if (filled) existing.source = 'dexscreener+geckoterminal';
  }

  return [...byAddr.values()].sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0));
}

export function selectPrimaryPool(pools: NormalizedDexPool[], minLiqUsd = MIN_QUALIFYING_LIQ_USD): NormalizedDexPool | null {
  if (pools.length === 0) return null;
  const priced = pools.filter(p => (p.priceUsd || 0) > 0);
  if (priced.length === 0) return pools[0];

  const maxLiq = Math.max(0, ...priced.map(p => p.liquidityUsd || 0));
  const deep = maxLiq > 0
    ? priced.filter(p => (p.liquidityUsd || 0) >= Math.max(minLiqUsd, maxLiq * 0.1))
    : [];
  const active = deep.filter(p => p.txCount24h === null || p.txCount24h > 0 || (p.volume24hUsd || 0) > 0);
  const candidates = active.length > 0
    ? active
    : deep.length > 0
      ? deep
      : priced.filter(p => (p.liquidityUsd || 0) > 0);

  if (candidates.length > 0) {
    return [...candidates].sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0))[0];
  }
  return [...priced].sort((a, b) => (b.volume24hUsd || 0) - (a.volume24hUsd || 0))[0];
}

export function separateMcapAndFdv(
  priceUsd: number | null,
  supply: number | null,
  fixedSupply: boolean,
  reportedMarketCap: number | null
): { marketCapUsd: number | null; fdvUsd: number | null; basis: 'fixed_supply' | 'reported' | null } {
  const fdvUsd = priceUsd && supply && priceUsd > 0 && supply > 0 ? priceUsd * supply : null;
  if (fixedSupply && fdvUsd) {
    return { marketCapUsd: fdvUsd, fdvUsd, basis: 'fixed_supply' };
  }
  if (reportedMarketCap && reportedMarketCap > 0) {
    return { marketCapUsd: reportedMarketCap, fdvUsd, basis: 'reported' };
  }
  return { marketCapUsd: null, fdvUsd, basis: null };
}

export class DexPoolAggregator {
  async fetchTokenMarket(
    mint: string,
    supplyInfo?: { supply: number | null; fixedSupply: boolean }
  ): Promise<AggregatedMarketSummary> {
    const [dexPairs, geckoRaw] = await Promise.all([
      this.fetchDexScreenerPairs(mint),
      this.fetchGeckoTerminalPools(mint)
    ]);

    const dexPools = dexPairs
      .map(p => normalizeDexScreenerPair(p, mint))
      .filter((p): p is NormalizedDexPool => p !== null);

    const geckoPools = geckoRaw
      .map(p => normalizeGeckoPool(p, mint))
      .filter((p): p is NormalizedDexPool => p !== null);

    const pools = mergeDexPools(dexPools, geckoPools);
    const primaryPool = selectPrimaryPool(pools);

    const qualifyingVolPools = pools.filter(
      p => (p === primaryPool || (p.liquidityUsd || 0) >= MIN_QUALIFYING_LIQ_USD) && p.volume24hUsd !== null
    );
    const liqPools = pools.filter(p => (p.liquidityUsd || 0) > 0);
    const oldestPool = pools
      .filter(p => p.createdAtMs !== null)
      .sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0))[0];

    const priceUsd = primaryPool?.priceUsd ?? null;
    const capRes = separateMcapAndFdv(
      priceUsd,
      supplyInfo?.supply ?? null,
      supplyInfo?.fixedSupply ?? false,
      primaryPool?.marketCapUsd ?? null
    );

    const fdvUsd = capRes.fdvUsd ?? primaryPool?.fdvUsd ?? null;
    const m5 = primaryPool?.m5;
    const buyPressure5mPct = m5 && m5.txs > 0 ? Number(((m5.buys / m5.txs) * 100).toFixed(1)) : null;

    return {
      mint,
      primaryPool,
      pools,
      priceUsd,
      liquidityTotalUsd: liqPools.length > 0 ? liqPools.reduce((s, p) => s + (p.liquidityUsd || 0), 0) : null,
      liquidityPoolCount: liqPools.length,
      volume24hUsd: qualifyingVolPools.length > 0
        ? qualifyingVolPools.reduce((s, p) => s + (p.volume24hUsd || 0), 0)
        : null,
      volumePoolCount: qualifyingVolPools.length,
      marketCapUsd: capRes.marketCapUsd,
      fdvUsd,
      capBasis: capRes.basis,
      firstPoolCreatedAtMs: oldestPool?.createdAtMs ?? null,
      buyPressure5mPct
    };
  }

  async fetchTrendingSolanaRadar(limit = 16): Promise<RadarTokenItem[]> {
    const tokens: RadarTokenItem[] = [];
    const seenMints = new Set<string>();

    // Query latest boosted Solana tokens + popular Solana search fallback
    try {
      const boostRes = await fetch('https://api.dexscreener.com/token-boosts/latest/v1');
      if (boostRes.ok) {
        const boosts = (await boostRes.json()) as any[];
        const solMints = (Array.isArray(boosts) ? boosts : [])
          .filter(b => b?.chainId === 'solana' && b?.tokenAddress)
          .map(b => String(b.tokenAddress))
          .slice(0, limit);

        if (solMints.length > 0) {
          const pairsRes = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${solMints.join(',')}`);
          if (pairsRes.ok) {
            const data = (await pairsRes.json()) as { pairs?: any[] };
            for (const p of data.pairs || []) {
              const mint = p?.baseToken?.address;
              if (!mint || seenMints.has(mint) || p.chainId !== 'solana') continue;
              seenMints.add(mint);
              tokens.push({
                mint,
                symbol: p.baseToken.symbol || 'UNKNOWN',
                name: p.baseToken.name || p.baseToken.symbol || 'Token',
                dexId: p.dexId || 'raydium',
                priceUsd: toPositiveNum(p.priceUsd),
                liquidityUsd: toPositiveNum(p.liquidity?.usd),
                volume24hUsd: toNonNegNum(p.volume?.h24),
                fdvUsd: toPositiveNum(p.fdv),
                marketCapUsd: toPositiveNum(p.marketCap),
                priceChange5m: Number.isFinite(Number(p.priceChange?.m5)) ? Number(p.priceChange.m5) : null,
                priceChange1h: Number.isFinite(Number(p.priceChange?.h1)) ? Number(p.priceChange.h1) : null,
                buys5m: Number(p.txns?.m5?.buys || 0),
                sells5m: Number(p.txns?.m5?.sells || 0),
                pairAddress: p.pairAddress || '',
                url: p.url || `https://dexscreener.com/solana/${mint}`
              });
            }
          }
        }
      }
    } catch {
      // Fallback below
    }

    if (tokens.length === 0) {
      try {
        const searchRes = await fetch('https://api.dexscreener.com/latest/dex/search?q=SOL');
        if (searchRes.ok) {
          const data = (await searchRes.json()) as { pairs?: any[] };
          for (const p of (data.pairs || []).filter(x => x.chainId === 'solana').slice(0, limit)) {
            const mint = p?.baseToken?.address;
            if (!mint || seenMints.has(mint)) continue;
            seenMints.add(mint);
            tokens.push({
              mint,
              symbol: p.baseToken.symbol || 'SOL',
              name: p.baseToken.name || 'Solana Token',
              dexId: p.dexId || 'raydium',
              priceUsd: toPositiveNum(p.priceUsd),
              liquidityUsd: toPositiveNum(p.liquidity?.usd),
              volume24hUsd: toNonNegNum(p.volume?.h24),
              fdvUsd: toPositiveNum(p.fdv),
              marketCapUsd: toPositiveNum(p.marketCap),
              priceChange5m: Number.isFinite(Number(p.priceChange?.m5)) ? Number(p.priceChange.m5) : null,
              priceChange1h: Number.isFinite(Number(p.priceChange?.h1)) ? Number(p.priceChange.h1) : null,
              buys5m: Number(p.txns?.m5?.buys || 0),
              sells5m: Number(p.txns?.m5?.sells || 0),
              pairAddress: p.pairAddress || '',
              url: p.url || `https://dexscreener.com/solana/${mint}`
            });
          }
        }
      } catch {
        // Ignore offline failure
      }
    }

    return tokens.slice(0, limit);
  }

  private async fetchDexScreenerPairs(mint: string): Promise<any[]> {
    try {
      const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(mint)}`);
      if (!res.ok) return [];
      const data = (await res.json()) as { pairs?: any[] };
      return Array.isArray(data.pairs) ? data.pairs : [];
    } catch {
      return [];
    }
  }

  private async fetchGeckoTerminalPools(mint: string): Promise<any[]> {
    try {
      const res = await fetch(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${encodeURIComponent(mint)}/pools?page=1`, {
        headers: { Accept: 'application/json' }
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { data?: any[] };
      return Array.isArray(data.data) ? data.data : [];
    } catch {
      return [];
    }
  }
}
