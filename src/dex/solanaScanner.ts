export const SOLANA_INFRA_OWNERS: Record<string, string> = {
  '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1': 'Raydium AMM Vault',
  'GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL': 'Raydium CPMM Vault',
  '1nc1nerator11111111111111111111111111111111': 'Burn Address',
  '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P': 'Pump.fun Curve',
  'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA': 'PumpSwap Pool',
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': 'Raydium V4 Pool',
  'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C': 'Raydium CPMM',
  'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK': 'Raydium CLMM',
  'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo': 'Meteora DLMM',
  'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc': 'Orca Whirlpool',
  'strmRqUCoQUgGUan5YhzUZa6KqdzwX5L6FpUxfmKg5m': 'Streamflow Locker',
  'LocpQgucEQHbqNABEYvBvwoxCPsSbG91A1QaQhQQqjn': 'Jupiter Locker',
  'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE': 'Raydium LP Lock'
};

export const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

export interface SolanaMintMetadata {
  mint: string;
  program: 'SPL Token' | 'Token-2022' | 'Unknown';
  decimals: number;
  supply: number;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  transferFeeBps: number | null;
  name: string | null;
  symbol: string | null;
}

export interface SolanaHolderEntry {
  tokenAccount: string;
  owner: string | null;
  amount: number;
  shareOfSupply: number;
  isInfraPool: boolean;
  infraLabel: string | null;
}

export interface SolanaOnChainSnapshot {
  mint: string;
  rpcAvailable: boolean;
  rpcError: string | null;
  mintInfo: SolanaMintMetadata | null;
  topHolders: SolanaHolderEntry[];
  nonPoolTop1Share: number;
  nonPoolTop10Share: number;
  nonPoolTop20Share: number;
  poolHeldShare: number;
}

const BASE58_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaAddress(value: string): boolean {
  return BASE58_REGEX.test(value.trim());
}

/**
 * Clean-room Solana public JSON-RPC reader for mint authorities, Token-2022 extensions,
 * and top holder concentration (filtering out DEX liquidity pools & lockers).
 */
export class SolanaOnChainScanner {
  private rpcUrl: string;

  constructor(rpcUrl = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com') {
    this.rpcUrl = rpcUrl;
  }

  private async rpcCall<T>(method: string, params: unknown[]): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(this.rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: controller.signal
      });
      if (!res.ok) {
        throw new Error(`Solana RPC HTTP ${res.status}`);
      }
      const json = (await res.json()) as { result?: T; error?: { message?: string } };
      if (json.error) {
        throw new Error(json.error.message || 'Solana RPC error');
      }
      return json.result as T;
    } finally {
      clearTimeout(timeout);
    }
  }

  static parseMintAccountInfo(mint: string, value: any): SolanaMintMetadata | null {
    if (!value?.data?.parsed || value.data.parsed.type !== 'mint') return null;
    const info = value.data.parsed.info || {};
    const decimals = Number(info.decimals || 0);
    const rawSupply = Number(info.supply || 0);
    const supply = decimals >= 0 ? rawSupply / Math.pow(10, decimals) : rawSupply;

    const extensions = Array.isArray(info.extensions) ? info.extensions : [];
    const feeExt = extensions.find((e: any) => e.extension === 'transferFeeConfig');
    const mdExt = extensions.find((e: any) => e.extension === 'tokenMetadata');

    let transferFeeBps: number | null = null;
    if (feeExt?.state) {
      const cfg = feeExt.state.newerTransferFee || feeExt.state.olderTransferFee;
      transferFeeBps = cfg ? Number(cfg.transferFeeBasisPoints || 0) : 0;
    }

    return {
      mint,
      program: value.owner === TOKEN_2022_PROGRAM
        ? 'Token-2022'
        : value.owner === SPL_TOKEN_PROGRAM
          ? 'SPL Token'
          : 'Unknown',
      decimals,
      supply,
      mintAuthority: info.mintAuthority || null,
      freezeAuthority: info.freezeAuthority || null,
      transferFeeBps,
      name: mdExt?.state?.name || null,
      symbol: mdExt?.state?.symbol || null
    };
  }

  async inspectMint(mint: string, knownPoolAddresses: string[] = []): Promise<SolanaOnChainSnapshot> {
    if (!isValidSolanaAddress(mint)) {
      return {
        mint,
        rpcAvailable: false,
        rpcError: 'Invalid Solana base58 address',
        mintInfo: null,
        topHolders: [],
        nonPoolTop1Share: 0,
        nonPoolTop10Share: 0,
        nonPoolTop20Share: 0,
        poolHeldShare: 0
      };
    }

    try {
      const [mintRes, largestRes] = await Promise.all([
        this.rpcCall<{ value: any }>('getAccountInfo', [mint, { encoding: 'jsonParsed' }]),
        this.rpcCall<{ value: Array<{ address: string; uiAmount: number | null; amount: string }> }>(
          'getTokenLargestAccounts',
          [mint]
        )
      ]);

      const mintInfo = SolanaOnChainScanner.parseMintAccountInfo(mint, mintRes?.value);
      const totalSupply = mintInfo?.supply || 0;
      const largestList = Array.isArray(largestRes?.value) ? largestRes.value.slice(0, 20) : [];

      const accountPubkeys = largestList.map(a => a.address);
      let parsedOwners: Array<{ owner: string | null }> = accountPubkeys.map(() => ({ owner: null }));

      if (accountPubkeys.length > 0) {
        try {
          const multi = await this.rpcCall<{ value: any[] }>('getMultipleAccounts', [
            accountPubkeys,
            { encoding: 'jsonParsed' }
          ]);
          parsedOwners = (multi?.value || []).map(acc => ({
            owner: acc?.data?.parsed?.info?.owner || null
          }));
        } catch {
          // Keep null owners if batch query throttles
        }
      }

      const poolSet = new Set(knownPoolAddresses);
      const holders: SolanaHolderEntry[] = largestList.map((acc, idx) => {
        const owner = parsedOwners[idx]?.owner || null;
        const amount = Number(acc.uiAmount || 0);
        const shareOfSupply = totalSupply > 0 ? amount / totalSupply : 0;

        const infraFromOwner = owner ? SOLANA_INFRA_OWNERS[owner] || null : null;
        const infraFromPool = (poolSet.has(acc.address) || (owner && poolSet.has(owner)))
          ? 'DEX Pool Vault'
          : null;
        const infraLabel = infraFromOwner || infraFromPool;

        return {
          tokenAccount: acc.address,
          owner,
          amount,
          shareOfSupply,
          isInfraPool: Boolean(infraLabel),
          infraLabel
        };
      });

      const nonPool = holders.filter(h => !h.isInfraPool);
      const poolHeldShare = holders.filter(h => h.isInfraPool).reduce((s, h) => s + h.shareOfSupply, 0);

      return {
        mint,
        rpcAvailable: true,
        rpcError: null,
        mintInfo,
        topHolders: holders,
        nonPoolTop1Share: nonPool[0]?.shareOfSupply || 0,
        nonPoolTop10Share: nonPool.slice(0, 10).reduce((s, h) => s + h.shareOfSupply, 0),
        nonPoolTop20Share: nonPool.slice(0, 20).reduce((s, h) => s + h.shareOfSupply, 0),
        poolHeldShare
      };
    } catch (err: any) {
      return {
        mint,
        rpcAvailable: false,
        rpcError: err?.message || 'Solana RPC unavailable',
        mintInfo: null,
        topHolders: [],
        nonPoolTop1Share: 0,
        nonPoolTop10Share: 0,
        nonPoolTop20Share: 0,
        poolHeldShare: 0
      };
    }
  }
}
