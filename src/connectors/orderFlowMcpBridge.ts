import fs from 'fs';
import path from 'path';
import { ChildProcess, spawn } from 'child_process';

export interface McpOrderFlowIntel {
  symbol: string;
  base: string;
  marketType: 'perpetual' | 'spot';
  obi: number | null;
  depth10bpImb: number | null;
  buyPct5m: number | null;
  delta5m: number | null;
  delta15m: number | null;
  buyPct15m: number | null;
  volumeZ1m: number | null;
  oiChange5mPct: number | null;
  oiRegime: string | null;
  funding8hPct: number | null;
  basisBps: number | null;
  longLiq5mUsd: number;
  shortLiq5mUsd: number;
  liqCascade: boolean;
  absorptionBias: 'BULLISH' | 'BEARISH' | 'NONE';
  icebergBias: 'BULLISH' | 'BEARISH' | 'NONE';
  microEvents: Array<{ kind: string; side: string; price?: number; notional?: string }>;
  signals: string[];
  liveVenuesCount: number;
  totalVenuesCount: number;
  warmingUp: boolean;
  fetchedAt: number;
}

export interface McpBridgeStatus {
  enabled: boolean;
  connected: boolean;
  url: string;
  managed: boolean;
  pid: number | null;
  markets: string[];
  lastError: string | null;
}

function parseUsdShort(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v !== 'string') return 0;
  const clean = v.replace(/[$,\s]/g, '').toUpperCase();
  const m = clean.match(/^(-?\d+(?:\.\d+)?)([KMB]?)$/);
  if (!m) return 0;
  const num = Number(m[1]);
  const mult = m[2] === 'B' ? 1e9 : m[2] === 'M' ? 1e6 : m[2] === 'K' ? 1e3 : 1;
  return Number.isFinite(num) ? num * mult : 0;
}

function extractMcpBase(symbol: string): { base: string; marketType: 'perpetual' | 'spot' } | null {
  const upper = symbol.trim().toUpperCase();
  if (!upper) return null;
  if (
    /^(NIFTY|BANKNIFTY|SENSEX|FINNIFTY|MIDCPNIFTY|INDIAVIX|BANKEX|BSE|CNX)/.test(upper) ||
    upper.endsWith('.NS') ||
    upper.endsWith('.BO') ||
    upper.startsWith('NSE:') ||
    upper.startsWith('BSE:') ||
    upper.startsWith('^')
  ) {
    return null;
  }
  if (upper === 'XAU/USD' || upper === 'XAUUSD' || upper === 'XAU/USDT' || upper === 'GOLD' || upper === 'XAUUSDT') {
    return { base: 'XAU', marketType: 'perpetual' };
  }
  if (upper === 'XAG/USD' || upper === 'XAGUSD' || upper === 'XAG/USDT' || upper === 'SILVER' || upper === 'XAGUSDT') {
    return { base: 'XAG', marketType: 'perpetual' };
  }
  const isPerp = upper.includes(':') || upper.includes('PERP');
  const clean = upper.split(':')[0].replace(/-PERP$/i, '').replace(/\/(USDT|USDC|USD)$/i, '').replace(/(USDT|USDC|USD)$/i, '');
  if (!clean || clean.length > 12) return null;
  return { base: clean, marketType: isPerp ? 'perpetual' : 'perpetual' };
}

/**
 * Connects Trading Worker & Brain to the multi-venue `order-flow-mcp` server
 * (10 exchanges: Binance, Bybit, OKX, Bitget, Hyperliquid, Deribit, Coinbase, Gate, KuCoin, Kraken, HTX).
 */
export class OrderFlowMcpBridge {
  private readonly baseUrl: string;
  private readonly authToken: string;
  private child: ChildProcess | null = null;
  private bootPromise: Promise<boolean> | null = null;
  private lastBootAttemptAt = 0;
  private lastError: string | null = null;
  private connected = false;
  private markets: string[] = [];
  private snapshotCache = new Map<string, { expiresAt: number; data: McpOrderFlowIntel | null }>();
  private screenerCache: { expiresAt: number; rows: any[]; events: any[] } = { expiresAt: 0, rows: [], events: [] };

  constructor() {
    const port = Number(process.env.ORDERFLOW_MCP_PORT || 3333);
    this.baseUrl = (process.env.ORDERFLOW_MCP_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, '');
    this.authToken = (process.env.ORDERFLOW_HTTP_TOKEN || '').trim();
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream'
    };
    if (this.authToken) h.authorization = `Bearer ${this.authToken}`;
    return h;
  }

  private canAutoSpawn(): boolean {
    if (process.env.NODE_ENV === 'test' || process.env.DISABLE_MCP_AUTOSPAWN === 'true') return false;
    if (process.env.ORDERFLOW_MCP_URL) return false;
    const entry = path.resolve(__dirname, '..', '..', 'order-flow-mcp', 'dist', 'index.js');
    return fs.existsSync(entry);
  }

  async ensureConnected(): Promise<boolean> {
    const healthy = await this.probeHealth(900);
    if (healthy) return true;
    if (!this.canAutoSpawn()) return false;
    if (this.bootPromise) return this.bootPromise;
    if (Date.now() - this.lastBootAttemptAt < 15_000) return false;

    this.lastBootAttemptAt = Date.now();
    this.bootPromise = (async () => {
      try {
        const mcpDir = path.resolve(__dirname, '..', '..', 'order-flow-mcp');
        const entry = path.join(mcpDir, 'dist', 'index.js');
        const port = new URL(this.baseUrl).port || '3333';
        const watch = process.env.ORDERFLOW_WATCH || 'XAU,BTC,ETH,SOL,BNB,XRP';
        const proc = spawn(process.execPath, [entry, '--http', '--port', port, '--host', '127.0.0.1', '--watch', watch], {
          cwd: mcpDir,
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe']
        });
        this.child = proc;
        proc.stderr?.on('data', chunk => {
          const msg = String(chunk || '').trim();
          if (msg && msg.toLowerCase().includes('error')) {
            this.lastError = msg.slice(-300);
          }
        });
        proc.on('exit', () => {
          if (this.child === proc) {
            this.child = null;
            this.connected = false;
          }
        });

        for (let i = 0; i < 12; i++) {
          await new Promise(r => setTimeout(r, 450));
          if (await this.probeHealth(700)) return true;
        }
        return false;
      } catch (err: any) {
        this.lastError = err?.message || 'Failed to spawn order-flow-mcp';
        return false;
      } finally {
        this.bootPromise = null;
      }
    })();

    return this.bootPromise;
  }

  private async probeHealth(timeoutMs = 1000): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/health`, { signal: controller.signal });
      if (!res.ok) {
        this.connected = false;
        return false;
      }
      const json = (await res.json()) as { ok?: boolean; markets?: string[] };
      this.connected = Boolean(json?.ok);
      if (Array.isArray(json?.markets)) this.markets = json.markets;
      if (this.connected) this.lastError = null;
      return this.connected;
    } catch {
      this.connected = false;
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async getScreenerData(): Promise<{ rows: any[]; events: any[] }> {
    if (this.screenerCache.expiresAt > Date.now()) {
      return { rows: this.screenerCache.rows, events: this.screenerCache.events };
    }
    const ready = await this.ensureConnected();
    if (!ready) return { rows: [], events: [] };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1600);
    try {
      const tokenQ = this.authToken ? `&token=${encodeURIComponent(this.authToken)}` : '';
      const res = await fetch(`${this.baseUrl}/screener/data.json?window=15m${tokenQ}`, { signal: controller.signal });
      if (!res.ok) return { rows: [], events: [] };
      const json = (await res.json()) as { rows?: any[]; events?: any[] };
      const rows = Array.isArray(json?.rows) ? json.rows : [];
      const events = Array.isArray(json?.events) ? json.events : [];
      this.screenerCache = { expiresAt: Date.now() + 3000, rows, events };
      return { rows, events };
    } catch {
      return { rows: [], events: [] };
    } finally {
      clearTimeout(timer);
    }
  }

  async fetchMarketSnapshot(symbol: string): Promise<McpOrderFlowIntel | null> {
    const parsed = extractMcpBase(symbol);
    if (!parsed) return null;

    const cacheKey = `${parsed.base}:${parsed.marketType}`;
    const cached = this.snapshotCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    const ready = await this.ensureConnected();
    if (!ready) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2200);
    try {
      const res = await fetch(`${this.baseUrl}/mcp`, {
        method: 'POST',
        headers: this.headers(),
        signal: controller.signal,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: {
            name: 'get_market_snapshot',
            arguments: { symbol: parsed.base, market_type: parsed.marketType }
          }
        })
      });
      if (!res.ok) return null;
      const rpc = (await res.json()) as { result?: { content?: Array<{ text?: string }>; isError?: boolean } };
      if (rpc?.result?.isError) return null;
      const rawText = rpc?.result?.content?.[0]?.text;
      if (!rawText) return null;

      const snap = JSON.parse(rawText) as any;
      const conns = Array.isArray(snap.connections) ? snap.connections : [];
      const liveVenuesCount = conns.filter((c: any) => c.status === 'live').length;
      const totalVenuesCount = conns.length;

      const microEvents = Array.isArray(snap.recent_micro_events) ? snap.recent_micro_events : [];
      let absBull = 0;
      let absBear = 0;
      let iceBull = 0;
      let iceBear = 0;
      for (const ev of microEvents) {
        const kind = String(ev.kind || '').toLowerCase();
        const side = String(ev.side || '').toLowerCase();
        if (kind === 'absorption') {
          if (side === 'bid') absBull++;
          else if (side === 'ask') absBear++;
        } else if (kind === 'iceberg') {
          if (side === 'bid') iceBull++;
          else if (side === 'ask') iceBear++;
        }
      }

      const depthBands = Array.isArray(snap.order_book?.depth) ? snap.order_book.depth : [];
      const band10bp = depthBands.find((b: any) => Number(b.band_pct) <= 0.15) || depthBands[0] || null;
      const longLiq5mUsd = parseUsdShort(snap.liquidations_5m?.long_usd);
      const shortLiq5mUsd = parseUsdShort(snap.liquidations_5m?.short_usd);

      // Cross-check cascade flag from screener row if available
      const scr = await this.getScreenerData().catch(() => ({ rows: [], events: [] }));
      const scrRow = scr.rows.find((r: any) => String(r.base || '').toUpperCase() === parsed.base);

      const intel: McpOrderFlowIntel = {
        symbol,
        base: parsed.base,
        marketType: parsed.marketType,
        obi: snap.order_book?.obi ?? (scrRow?.obi ?? null),
        depth10bpImb: band10bp?.imbalance ?? null,
        buyPct5m: snap.flow?.last_5m?.buy_pct ?? (scrRow?.buy_pct_5m ?? null),
        delta5m: snap.flow?.last_5m?.delta ?? (scrRow?.delta_5m ?? null),
        delta15m: snap.flow?.last_15m?.delta ?? null,
        buyPct15m: snap.flow?.last_15m?.buy_pct ?? null,
        volumeZ1m: snap.flow?.volume_z_1m ?? (scrRow?.volume_z_1m ?? null),
        oiChange5mPct: snap.derivatives?.oi_change_5m_pct ?? (scrRow?.oi_change_5m_pct ?? null),
        oiRegime: snap.derivatives?.oi_regime_5m ?? null,
        funding8hPct: snap.derivatives?.funding_8h_pct ?? (scrRow?.funding_8h_pct ?? null),
        basisBps: snap.derivatives?.basis_bps ?? null,
        longLiq5mUsd,
        shortLiq5mUsd,
        liqCascade: Boolean(scrRow?.cascade) || longLiq5mUsd + shortLiq5mUsd >= 250_000,
        absorptionBias: absBull > absBear ? 'BULLISH' : absBear > absBull ? 'BEARISH' : 'NONE',
        icebergBias: iceBull > iceBear ? 'BULLISH' : iceBear > iceBull ? 'BEARISH' : 'NONE',
        microEvents: microEvents.slice(0, 5),
        signals: Array.isArray(snap.signals) ? snap.signals : [],
        liveVenuesCount,
        totalVenuesCount,
        warmingUp: Boolean(snap.warming_up),
        fetchedAt: Date.now()
      };

      this.snapshotCache.set(cacheKey, { expiresAt: Date.now() + 4000, data: intel });
      return intel;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  getStatus(): McpBridgeStatus {
    return {
      enabled: this.canAutoSpawn() || Boolean(process.env.ORDERFLOW_MCP_URL),
      connected: this.connected,
      url: this.baseUrl,
      managed: Boolean(this.child && !this.child.killed),
      pid: this.child?.pid ?? null,
      markets: this.markets,
      lastError: this.lastError
    };
  }

  shutdown(): void {
    if (this.child && !this.child.killed) {
      try {
        this.child.kill();
      } catch {
        // Ignore
      }
      this.child = null;
    }
    this.connected = false;
  }
}

export const sharedOrderFlowMcpBridge = new OrderFlowMcpBridge();
