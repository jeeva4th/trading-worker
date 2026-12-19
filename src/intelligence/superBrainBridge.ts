import { runPythonQuantBridge } from '../engine/pythonQuantBridge';
import { Candle } from '../types';

export interface SuperBrainDecisionPayload {
  schema_version?: string;
  decision_id: string;
  timestamp_utc: string;
  symbol: string;
  timeframe: string;
  shadow_mode: boolean;
  final_action: 'BUY' | 'SELL' | 'HOLD';
  live_action: 'BUY' | 'SELL' | 'HOLD';
  ensemble_score: number;
  approved_size_pct: number;
  regime: string;
  veto_reasons: string[];
  module_weights?: Record<string, number>;
  macro?: {
    dxy?: number;
    us10y_yield?: number;
    vix?: number;
    gold_usd?: number;
    source?: string;
  };
  qlib_alpha?: {
    alpha_score: number;
    expected_return_pct: number;
    confidence: number;
    model_backend: string;
    qlib_repo_present?: boolean;
  };
  research_verdict?: {
    direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    conviction: number;
    bull_case?: string;
    bear_case?: string;
    macro_regime?: string;
    tradingagents_repo_present?: boolean;
  };
  committee_verdict?: {
    approved: boolean;
    consensus_action: 'BUY' | 'SELL' | 'HOLD';
    consensus_score: number;
    approved_size_pct: number;
    veto_reasons: string[];
    persona_votes?: Array<{ persona: string; signal: string; weight: number; rationale: string }>;
    hedge_fund_repo_present?: boolean;
  };
  exit_plan?: {
    stoploss_guard_paused?: boolean;
    retrain_due?: boolean;
    trailing_stop_offset_pct?: number;
    freqtrade_repo_present?: boolean;
  };
}

export interface HyperliquidMarketCoin {
  coin: string;
  maxLeverage: number;
  markPx: number;
  funding: number;
  openInterest: number;
  dayNtlVlm: number;
}

export interface AlphalensIcPayload {
  engine: string;
  alphalensInstalled: boolean;
  symbol: string;
  horizonBars: number;
  bars: number;
  bestFactor: string;
  factors: Record<string, { ic: number; pValue: number; samples: number }>;
}

export interface BacktestPyPayload {
  engine: string;
  symbol: string;
  bars: number;
  metrics: {
    returnPct: number;
    buyHoldReturnPct: number;
    sharpeRatio: number;
    sortinoRatio: number;
    maxDrawdownPct: number;
    winRatePct: number;
    profitFactor: number;
    trades: number;
  };
}

export interface EdgarFilingsPayload {
  ticker: string;
  name: string;
  cik: string;
  filings: Array<{ form: string; filingDate: string; accessionNumber: string; description: string }>;
}

interface CachedEntry<T> {
  value: T;
  fetchedAt: number;
}

/**
 * Non-blocking TTL-cached bridge connecting the TypeScript Trading Worker & Council
 * to the 5-Repo Python SuperBrain Ensemble (`OpenBB`, `Qlib`, `TradingAgents`, `AI-Hedge-Fund`, `Freqtrade`)
 * and `hyperliquid-python-sdk` perpetuals market data.
 */
export class SuperBrainBridge {
  private decisionCache = new Map<string, CachedEntry<SuperBrainDecisionPayload>>();
  private inflightDecisions = new Set<string>();
  private alphalensCache = new Map<string, CachedEntry<AlphalensIcPayload>>();
  private inflightAlphalens = new Set<string>();
  private backtestPyCache = new Map<string, CachedEntry<BacktestPyPayload>>();
  private inflightBacktestPy = new Set<string>();
  private edgarCache = new Map<string, CachedEntry<EdgarFilingsPayload>>();
  private inflightEdgar = new Set<string>();
  private hlMarketsCache: CachedEntry<HyperliquidMarketCoin[]> | null = null;
  private hlInflight = false;
  private readonly dataDir: string;
  private readonly decisionTtlMs: number;
  private readonly hlTtlMs: number;

  constructor(dataDir: string, decisionTtlMs = 5 * 60 * 1000, hlTtlMs = 2 * 60 * 1000) {
    this.dataDir = dataDir;
    this.decisionTtlMs = decisionTtlMs;
    this.hlTtlMs = hlTtlMs;
  }

  private key(symbol: string, timeframe: string): string {
    return `${symbol.trim().toUpperCase()}::${timeframe.trim().toLowerCase()}`;
  }

  getCachedDecision(symbol: string, timeframe: string): SuperBrainDecisionPayload | null {
    const entry = this.decisionCache.get(this.key(symbol, timeframe));
    if (!entry) return null;
    return entry.value;
  }

  getLatestCachedDecision(): SuperBrainDecisionPayload | null {
    let latest: CachedEntry<SuperBrainDecisionPayload> | null = null;
    for (const entry of this.decisionCache.values()) {
      if (!latest || entry.fetchedAt > latest.fetchedAt) {
        latest = entry;
      }
    }
    return latest ? latest.value : null;
  }

  getCachedHyperliquidCoin(symbol: string): HyperliquidMarketCoin | null {
    if (!this.hlMarketsCache) return null;
    const base = symbol.split('/')[0].replace(/:.*$/, '').trim().toUpperCase();
    return this.hlMarketsCache.value.find(m => m.coin.toUpperCase() === base) || null;
  }

  getCachedAlphalens(symbol: string, timeframe: string): AlphalensIcPayload | null {
    return this.alphalensCache.get(this.key(symbol, timeframe))?.value || null;
  }

  getCachedBacktestPy(symbol: string, timeframe: string): BacktestPyPayload | null {
    return this.backtestPyCache.get(this.key(symbol, timeframe))?.value || null;
  }

  getCachedEdgar(symbol: string): EdgarFilingsPayload | null {
    const ticker = symbol.split('/')[0].replace(/:.*$/, '').trim().toUpperCase();
    return this.edgarCache.get(ticker)?.value || null;
  }

  private isUsEquityTicker(symbol: string): boolean {
    const upper = symbol.trim().toUpperCase();
    if (upper.includes('/') || upper.includes('XAU') || upper.includes('GOLD') || upper.endsWith('.NS') || upper.endsWith('.BO')) {
      return false;
    }
    return /^[A-Z]{1,5}$/.test(upper);
  }

  scheduleRefresh(
    symbol: string,
    timeframe: string,
    candles: Candle[],
    risk?: { openPositionsCount?: number; currentDailyLossPct?: number; currentHeatPct?: number }
  ): void {
    const k = this.key(symbol, timeframe);
    const existing = this.decisionCache.get(k);
    const isFresh = existing && (Date.now() - existing.fetchedAt) < this.decisionTtlMs;
    if (!isFresh && !this.inflightDecisions.has(k) && candles.length >= 30) {
      this.inflightDecisions.add(k);
      const compactCandles = candles.slice(-180).map(c => ({
        timestamp: c.timestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume ?? 0
      }));
      void runPythonQuantBridge<{ ok: boolean; decision?: SuperBrainDecisionPayload }>('superbrain_eval', {
        dataDir: this.dataDir,
        symbol,
        timeframe,
        candles: compactCandles,
        offline: false,
        disableLlm: true,
        openPositionsCount: risk?.openPositionsCount ?? 0,
        currentDailyLossPct: risk?.currentDailyLossPct ?? 0,
        currentHeatPct: risk?.currentHeatPct ?? 0
      }, 35000)
        .then(res => {
          if (res.ok && res.decision) {
            this.decisionCache.set(k, { value: res.decision, fetchedAt: Date.now() });
          }
        })
        .catch(() => {})
        .finally(() => {
          this.inflightDecisions.delete(k);
        });
    }

    const hlFresh = this.hlMarketsCache && (Date.now() - this.hlMarketsCache.fetchedAt) < this.hlTtlMs;
    if (!hlFresh && !this.hlInflight) {
      this.hlInflight = true;
      void runPythonQuantBridge<{ ok: boolean; topMarkets?: HyperliquidMarketCoin[] }>('hyperliquid_markets', { limit: 40 }, 15000)
        .then(res => {
          if (res.ok && Array.isArray(res.topMarkets)) {
            this.hlMarketsCache = { value: res.topMarkets, fetchedAt: Date.now() };
          }
        })
        .catch(() => {})
        .finally(() => {
          this.hlInflight = false;
        });
    }

    if (candles.length >= 45) {
      const compact = candles.slice(-180).map(c => ({
        timestamp: c.timestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume ?? 0
      }));

      const alExisting = this.alphalensCache.get(k);
      if ((!alExisting || (Date.now() - alExisting.fetchedAt) >= this.decisionTtlMs) && !this.inflightAlphalens.has(k)) {
        this.inflightAlphalens.add(k);
        void runPythonQuantBridge<AlphalensIcPayload & { ok: boolean }>('alphalens_ic', { symbol, candles: compact, horizon: 5 }, 20000)
          .then(res => {
            if (res.ok && res.factors) {
              this.alphalensCache.set(k, { value: res as unknown as AlphalensIcPayload, fetchedAt: Date.now() });
            }
          })
          .catch(() => {})
          .finally(() => this.inflightAlphalens.delete(k));
      }

      const btExisting = this.backtestPyCache.get(k);
      if ((!btExisting || (Date.now() - btExisting.fetchedAt) >= this.decisionTtlMs * 2) && !this.inflightBacktestPy.has(k)) {
        this.inflightBacktestPy.add(k);
        void runPythonQuantBridge<BacktestPyPayload & { ok: boolean }>('backtest_py', { symbol, candles: compact }, 20000)
          .then(res => {
            if (res.ok && res.metrics) {
              this.backtestPyCache.set(k, { value: res as unknown as BacktestPyPayload, fetchedAt: Date.now() });
            }
          })
          .catch(() => {})
          .finally(() => this.inflightBacktestPy.delete(k));
      }
    }

    if (this.isUsEquityTicker(symbol)) {
      const ticker = symbol.trim().toUpperCase();
      const edExisting = this.edgarCache.get(ticker);
      if ((!edExisting || (Date.now() - edExisting.fetchedAt) >= 30 * 60 * 1000) && !this.inflightEdgar.has(ticker)) {
        this.inflightEdgar.add(ticker);
        void runPythonQuantBridge<EdgarFilingsPayload & { ok: boolean }>('edgar_filings', { ticker, limit: 5 }, 20000)
          .then(res => {
            if (res.ok && Array.isArray(res.filings)) {
              this.edgarCache.set(ticker, { value: res as unknown as EdgarFilingsPayload, fetchedAt: Date.now() });
            }
          })
          .catch(() => {})
          .finally(() => this.inflightEdgar.delete(ticker));
      }
    }
  }
}
