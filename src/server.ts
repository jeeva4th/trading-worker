import 'dotenv/config';
import http from 'http';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import { URL } from 'url';
import { ExchangeConnector } from './connectors/exchange';
import { OrderFlowConnector } from './connectors/orderFlowConnector';
import { INDIAN_INDEX_CATALOG, isIndianMarketSymbol } from './connectors/indianMarket';
import { TechnicalIndicators } from './indicators';
import { BacktestEngine } from './engine/backtester';
import { PaperTrader } from './engine/paperTrader';
import { runStrategyArena } from './engine/strategyArena';
import { PerformanceAnalyticsEngine } from './analytics/performanceEngine';
import { AiConfigStore } from './analyst/aiConfig';
import { AiTradingAnalyst } from './analyst/aiAnalyst';
import { ChatTurn, QuantChatAgent } from './analyst/chatAgent';
import { PatternAnalyzer } from './analyst/patternAnalyzer';
import { getMarketSessionStatus, MarketIntelligenceEngine } from './intelligence/marketRegime';
import { buildQuantIntelligence } from './intelligence/quantIntelligence';
import { escapeTelegramHtml, TelegramControl, TelegramNotifier } from './notifications/telegram';
import { AlertStore, sanitizeForLog, SETTING_SPECS, validateSetting as validateTelegramSetting } from './notifications/telegramControl';
import { gradeCandidate } from './engine/gradeGate';
import { formatPreMarketTelegramHtml, MarketOpenNotifier } from './notifications/marketOpenNotifier';
import { AssetPredictor, DEFAULT_PREDICTION_ASSETS } from './intelligence/assetPredictor';
import { createStrategy, EmaVwapLiquidityStrategy, STRATEGY_CATALOG } from './strategies';
import { ConfluenceEntryEngine } from './engine/confluenceEngine';
import { MultiAgentTradingCouncil } from './agents/tradingCouncil';
import { globalPerfMonitor } from './monitoring/perfMonitor';
import { Candle, DEFAULT_STRATEGY_SETTINGS, StrategyId, StrategySettings } from './types';
import { parseTradingViewInput } from './utils/tradingviewParser';
import { registerPersistMirror } from './utils/logger';
import { exportDataDirBundle, importDataDirBundle, RemoteDbClient } from './db/deviceDb';
import { DexPoolAggregator, DexRiskScorer } from './dex';
import { EconomicNewsEngine } from './news';
import {
  formatInstrumentPrice,
  hydrateInstrumentsFromCcxt,
  instrumentsPublicJson,
  isSessionOpen,
  resolveInstrument
} from './config/instruments';
import { buildParityReport, CandleSync } from './connectors/candleSync';

const numParam = (v: unknown, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const PORT = Math.min(65535, Math.max(1, Math.round(numParam(process.env.PORT, 5555))));
const HOST = process.env.HOST || '0.0.0.0';
const WEB_DIR = path.join(__dirname, '..', 'web');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const REMOTE_DB_URL = (process.env.REMOTE_DB_URL || '').trim();
const SYNC_SECRET = (process.env.SYNC_SECRET || '').trim();
const ORDERFLOW_PORT = Math.min(65535, Math.max(1, Math.round(numParam(process.env.ORDERFLOW_PORT, 4568))));
const ORDERFLOW_DIR = path.join(__dirname, '..', 'order-flow-screener');
let orderflowProcess: ReturnType<typeof spawn> | null = null;
let orderflowLastError: string | null = null;

function isOrderflowInstalled(): boolean {
  return fs.existsSync(path.join(ORDERFLOW_DIR, 'package.json')) && fs.existsSync(path.join(ORDERFLOW_DIR, 'node_modules'));
}

function isOrderflowBuilt(): boolean {
  return fs.existsSync(path.join(ORDERFLOW_DIR, '.next', 'BUILD_ID'));
}

function probeOrderflowScreener(timeoutMs = 1500): Promise<boolean> {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port: ORDERFLOW_PORT, path: '/', timeout: timeoutMs }, res => {
      res.resume();
      resolve((res.statusCode || 500) < 500);
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

async function getOrderflowStatus() {
  const installed = isOrderflowInstalled();
  const built = isOrderflowBuilt();
  const running = await probeOrderflowScreener();
  return {
    installed,
    built,
    running,
    managed: Boolean(orderflowProcess && !orderflowProcess.killed),
    pid: orderflowProcess?.pid || null,
    port: ORDERFLOW_PORT,
    url: `http://localhost:${ORDERFLOW_PORT}`,
    lastError: orderflowLastError
  };
}

const remoteDbClient = REMOTE_DB_URL ? new RemoteDbClient(REMOTE_DB_URL, SYNC_SECRET) : null;
if (remoteDbClient) {
  registerPersistMirror({
    onWriteJson: (filePath, serialized) => remoteDbClient.queueFileWrite(filePath, serialized),
    onAppendLine: (filePath, line) => remoteDbClient.queueAppendLine(filePath, line)
  });
}

const exchange = new ExchangeConnector('binance');
const orderFlowConnector = new OrderFlowConnector(6000);
const telegramNotifier = new TelegramNotifier(DATA_DIR);
const economicNewsEngine = new EconomicNewsEngine();
const paperTrader = new PaperTrader('binance', DATA_DIR, telegramNotifier, economicNewsEngine);
const assetPredictor = new AssetPredictor(exchange, economicNewsEngine, paperTrader.getState().settings);
const marketOpenNotifier = new MarketOpenNotifier(assetPredictor, telegramNotifier, DATA_DIR);
// Official kline WS sync (monotonic/dedup/gap-backfill) alongside wsStream.
const candleSync = new CandleSync((symbol, timeframe, limit) =>
  exchange.fetchFastKlines(symbol, timeframe, limit)
);
// Non-blocking registry precision hydration; offline boot keeps fallbacks.
void hydrateInstrumentsFromCcxt(() => exchange.loadMarketsForHydration());

const telegramChatHistories = new Map<string, ChatTurn[]>();

// ---------------------------------------------------------------------------
// Telegram mobile control (ctx.control): implemented over the SAME
// paperTrader / exchange / order-flow / candle-sync singletons as the
// dashboard API. Paper only — nothing here can enable live trading.
// All replies are HTML with user/market strings escaped; missing or stale
// data is stated explicitly instead of inventing numbers.
// ---------------------------------------------------------------------------

const telegramAlertStore = new AlertStore(path.join(DATA_DIR, 'telegram_alerts.json'));
let telegramAlertTimer: NodeJS.Timeout | null = null;
let telegramAlertCheckRunning = false;
let telegramBacktestRunning = false;

const tgEsc = (v: unknown): string => escapeTelegramHtml(String(v ?? ''));
const tgNum = (v: unknown, digits = 2): string =>
  typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : 'unavailable';
const tgSigned = (v: unknown, digits = 2): string =>
  typeof v === 'number' && Number.isFinite(v) ? `${v >= 0 ? '+' : '-'}${Math.abs(v).toFixed(digits)}` : 'unavailable';
const tgTrunc = (v: unknown, max = 220): string => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const tgErrText = (err: unknown): string =>
  tgEsc(tgTrunc(sanitizeForLog(err instanceof Error ? err.message : String(err ?? 'unknown error')), 180));
const tgAge = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return 'unavailable';
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${sec % 60}s`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
  return `${Math.floor(sec / 86400)}d ${Math.floor((sec % 86400) / 3600)}h`;
};
const tgUptime = (): string => tgAge(process.uptime() * 1000);

/** Bare-symbol normalization shared by every control command. */
function tgNormalizeSymbol(input?: string | null): string | null {
  const raw = String(input ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!raw) return null;
  if (raw === 'GOLD' || raw === 'XAUUSD' || raw === 'XAU') return 'XAU/USD';
  if (raw === 'NIFTY' || raw === 'NIFTY50') return 'NIFTY50';
  if (raw === 'BANKNIFTY') return 'BANKNIFTY';
  const bareCrypto = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE'];
  if (bareCrypto.includes(raw)) return `${raw}/USDT`;
  if (raw.endsWith('USDT') && bareCrypto.includes(raw.slice(0, -4))) return `${raw.slice(0, -4)}/USDT`;
  return raw;
}

const TG_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '1w'];
function tgTimeframe(tf?: string): string | null {
  if (!tf) return paperTrader.getState().timeframe || '1h';
  const wanted = String(tf).trim().toLowerCase();
  return TG_TIMEFRAMES.includes(wanted) ? wanted : null;
}
const tgBadTf = (tf?: string): string =>
  `⚠️ Unsupported timeframe <code>${tgEsc(tf)}</code>. Allowed: ${TG_TIMEFRAMES.join(', ')}.`;

function tgFmtPrice(symbol: string, value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'unavailable';
  const inst = resolveInstrument(symbol);
  return inst ? formatInstrumentPrice(inst, value) : tgNum(value, value >= 100 ? 2 : 4);
}

function tgAtr(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const trs: number[] = [];
  for (let i = Math.max(1, candles.length - period); i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose)));
  }
  return trs.length ? trs.reduce((a, b) => a + b, 0) / trs.length : 0;
}

/** Parity report mirroring GET /api/data/parity-check exactly. */
async function tgParityReport(symbol: string, timeframe: string) {
  const inst = resolveInstrument(symbol);
  if (!inst) return null;
  const startedAt = Date.now();
  let source = 'candleSync-ws';
  if (inst.marketType === 'binance_spot' || inst.marketType === 'binance_futures') {
    candleSync.ensureStream(symbol, timeframe);
  }
  let candle = candleSync.getLatest(symbol, timeframe);
  let lastPrice: number | null = null;
  try {
    lastPrice = await exchange.fetchFastPrice(symbol);
  } catch { lastPrice = null; }
  if (!candle) {
    try {
      const klines = await exchange.fetchFastKlines(symbol, timeframe, 2);
      if (klines && klines.length) {
        candleSync.seed(symbol, timeframe, klines);
        candle = candleSync.getLatest(symbol, timeframe);
        source = 'rest-klines';
      }
    } catch { /* explicit unavailable below */ }
  }
  if (!candle && lastPrice === null) source = 'unavailable';
  const snap = orderFlowConnector.getCachedOrRefresh(symbol);
  const report = buildParityReport(inst, symbol, timeframe, {
    candle,
    lastPrice,
    spreadBps: snap ? snap.spreadBps : null,
    latencyMs: Date.now() - startedAt,
    health: candleSync.health(inst, symbol, timeframe),
    sessionOpen: isSessionOpen(inst),
    source
  });
  return { inst, report, sync: candleSync.stats(symbol, timeframe) };
}

/** One council + confluence evaluation over fresh candles (260 bars). */
async function tgEvaluate(symbol: string, timeframe: string) {
  const state = paperTrader.getState();
  const candles = await exchange.fetchCandles(symbol, timeframe, 260);
  if (!candles || candles.length === 0) {
    throw new Error(`no candles returned for ${symbol} ${timeframe} (feed unavailable)`);
  }
  const orderFlow = await orderFlowConnector.fetchSnapshot(symbol).catch(() => null);
  const council = new MultiAgentTradingCouncil(state.settings).evaluate(
    candles, symbol, null, null, false,
    { equity: state.equity, availableCash: state.cashBalance, openPositions: state.positions, orderFlow }
  );
  const confluence = ConfluenceEntryEngine.evaluate(candles, symbol, state.settings);
  const diagnostics = council.signal.diagnostics || confluence.signal.diagnostics || null;
  const last = candles[candles.length - 1];
  const atr = council.regime?.atr > 0 ? council.regime.atr : tgAtr(candles);
  return { state, candles, orderFlow, council, confluence, diagnostics, price: last.close, atr };
}

type TgEvaluation = Awaited<ReturnType<typeof tgEvaluate>>;

function tgGradeSetup(
  symbol: string,
  ev: TgEvaluation,
  side: 'LONG' | 'SHORT',
  entry: number,
  stopLoss?: number,
  takeProfit?: number
) {
  return gradeCandidate({
    symbol,
    side,
    price: entry,
    atr: ev.atr,
    stopLoss,
    takeProfit,
    diagnostics: ev.diagnostics,
    regime: ev.council.regime,
    mtf: null,
    orderFlow: ev.orderFlow,
    settings: ev.state.settings
  });
}

const TG_GRADE_ORDER: Record<string, number> = { 'A+': 0, A: 1, B: 2, C: 3 };

function buildTelegramControl(): TelegramControl {
  return {
    async health() {
      const st = paperTrader.getState();
      const stream = exchange.getStreamStats();
      const tickAge = st.lastTickAt ? Date.now() - st.lastTickAt : null;
      let parityLine = 'Parity: unavailable';
      try {
        const p = await tgParityReport(st.symbol, st.timeframe);
        parityLine = p
          ? `Parity (${tgEsc(st.symbol)}): ${p.report.stale ? '⚠️ STALE' : '✅ fresh'} · tick age ${tgAge(p.report.tickAgeMs)} · source ${tgEsc(p.report.source)}${p.report.warnings.length ? ` · ${p.report.warnings.length} warning(s)` : ''}`
          : `Parity: unknown instrument ${tgEsc(st.symbol)}`;
      } catch (err) {
        parityLine = `Parity: unavailable (${tgErrText(err)})`;
      }
      const risk = st.riskState;
      return [
        `🩺 <b>Health — PAPER</b> (live trading off)`,
        `Uptime: ${tgUptime()} · Bot: ${st.running ? (st.paused ? '⏸ paused' : '▶️ running') : '⏹ stopped'}`,
        `Active: <b>${tgEsc(st.symbol)}</b> ${tgEsc(st.timeframe)} · ${tgEsc(st.strategyName)}`,
        `Equity: $${tgNum(st.equity)} · Open positions: ${st.positions.length} · Pending limits: ${(st.pendingLimitOrders || []).length}`,
        `Feed: ${tgEsc(exchange.getExchangeName())} · WS streams ${stream.wsActiveStreams} · cached series ${stream.cachedCandleSeries}`,
        `Last tick: ${st.lastTickAt ? `${tgAge(tickAge)} ago` : 'unavailable (no tick yet)'}`,
        parityLine,
        `Circuit breaker: ${st.circuitBreakerTriggered || risk?.emergencyShutdown ? `🛑 TRIGGERED${risk?.killSwitchReason ? ` (${tgEsc(tgTrunc(risk.killSwitchReason, 120))})` : ''}` : '✅ clear'} · Daily PnL: ${tgSigned(risk?.dailyPnl)} (${tgSigned(risk?.dailyPnlPercent)}%)`,
        `Telegram: ${telegramNotifier.getPublicConfig().configured ? 'configured' : 'not configured'}`
      ].join('\n');
    },

    async parity(symbolArg?: string) {
      const st = paperTrader.getState();
      const symbol = tgNormalizeSymbol(symbolArg) || st.symbol;
      try {
        const p = await tgParityReport(symbol, st.timeframe);
        if (!p) return `⚠️ Unknown instrument: <code>${tgEsc(symbolArg || symbol)}</code> — parity unavailable.`;
        const r = p.report;
        const lines = [
          `🧭 <b>Parity — ${tgEsc(symbol)}</b> ${tgEsc(st.timeframe)} ${r.stale ? '⚠️ STALE' : '✅ fresh'}`,
          `TV: <code>${tgEsc(r.tvSymbol)}</code> · Venue: ${tgEsc(r.venue.exchange)}/${tgEsc(r.venue.marketType)} · Session: ${r.sessionOpen ? 'open' : 'closed'} (${tgEsc(r.timezone)})`,
          `Last price: ${tgFmtPrice(symbol, r.lastPrice)} · Candle close: ${r.candle ? tgFmtPrice(symbol, r.candle.close) : 'unavailable'}${r.candle ? ` (${r.candle.closed ? 'closed' : 'forming'})` : ''}`,
          `Tick age: ${tgAge(r.tickAgeMs)} (stale after ${tgAge(r.staleAfterMs)}) · Source: ${tgEsc(r.source)} · Latency: ${r.feedLatencyMs === null ? 'unavailable' : `${r.feedLatencyMs}ms`}`,
          `Spread: ${r.spreadBps === null ? 'unavailable' : `${tgNum(r.spreadBps, 2)} bps`} · Sync bars: ${p.sync.bars} · gaps: ${p.sync.openGaps} open / ${p.sync.gapsDetected} detected · dropped OOO: ${p.sync.droppedOutOfOrder}`,
          `Precision: ${r.pricePrecision} dp (${tgEsc(r.precisionSource)}) · Tick: ${tgNum(r.tickSize, 8)}${r.basisBadge ? ` · ⚠️ basis: ${tgEsc(tgTrunc(r.basisNote || 'chart feed differs from execution venue', 140))}` : ''}`
        ];
        if (r.warnings.length) lines.push(...r.warnings.map(w => `⚠️ ${tgEsc(w)}`));
        return lines.join('\n');
      } catch (err) {
        return `⚠️ Parity unavailable for <b>${tgEsc(symbol)}</b>: ${tgErrText(err)}`;
      }
    },

    async feed() {
      const st = paperTrader.getState();
      const stream = exchange.getStreamStats();
      const sync = candleSync.stats(st.symbol, st.timeframe);
      const prices = Object.entries(st.priceBySymbol || {}).slice(0, 12);
      return [
        `📡 <b>Feed — ${tgEsc(exchange.getExchangeName())}</b> (PAPER)`,
        `WS streams: ${stream.wsActiveStreams} · Cached candle series: ${stream.cachedCandleSeries}`,
        `Active ${tgEsc(st.symbol)} ${tgEsc(st.timeframe)}: sync bars ${sync.bars} · last sync tick ${sync.lastTickAt ? `${tgAge(Date.now() - sync.lastTickAt)} ago` : 'unavailable'} · open gaps ${sync.openGaps}`,
        `Worker last tick: ${st.lastTickAt ? `${tgAge(Date.now() - st.lastTickAt)} ago` : 'unavailable (no tick yet)'} · Poll: ${tgAge(st.pollIntervalMs)}`,
        prices.length
          ? `Last prices:\n${prices.map(([sym, px]) => `• ${tgEsc(sym)}: ${tgFmtPrice(sym, px)}`).join('\n')}`
          : 'Last prices: unavailable (none recorded yet)'
      ].join('\n');
    },

    logs(n?: number) {
      const limit = Math.min(50, Math.max(1, Math.floor(Number(n) || 15)));
      try {
        const entries = [...paperTrader.getAuditLogs(limit)].reverse();
        if (!entries.length) return '🧾 <b>Logs</b>\nNo audit log entries recorded yet.';
        return [
          `🧾 <b>Logs</b> (last ${entries.length}, oldest → newest)`,
          ...entries.map(e =>
            `<code>${tgEsc(new Date(e.timestamp).toISOString().slice(11, 19))}</code> [${tgEsc(e.level)}] ${tgEsc(tgTrunc(sanitizeForLog(e.message), 200))}`
          )
        ].join('\n');
      } catch (err) {
        return `⚠️ Logs unavailable: ${tgErrText(err)}`;
      }
    },

    rules() {
      return [
        `📜 <b>Trading Rules — AetherQuant</b> (summary of TRADING_RULES.md)`,
        `<b>Grades:</b> A+ 6/6 pillars → 1.0× size · A 5/6 → 0.5× · B/C → no trade, shadow-journal only. Order flow required for A+.`,
        `<b>Risk:</b> base ≤0.5% equity/trade (grade multipliers never exceed it) · min R:R 2.0 after fees/slippage/spread · correlation cluster = one bet.`,
        `<b>Entry:</b> retest of broken level/zone after displacement — never chase. Stop beyond invalidation; never widen stop, never average a loser.`,
        `<b>Gates:</b> session, volatility, high-impact news blackout, correlation cap — any failure = shadow with reason.`,
        `<b>Discipline:</b> max 3 trades/day · 2 consecutive losses → 60m revenge cooldown · drawdown cuts: −3%→0.5×, −6%→0.25× (never &gt;1.0×, no martingale).`,
        `<b>Expectancy:</b> bucket (family|grade|session) auto-disables at ≥30 trades with expectancy &lt;0R or PF &lt;1; re-enable = 10-trade probation.`,
        `<b>Phase 12 gate:</b> 100–200 paper trades under these rules before any live review. Paper is default; live stays OFF.`
      ].join('\n');
    },

    version() {
      let pkgVersion = 'unavailable';
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
        if (typeof pkg?.version === 'string' && pkg.version) pkgVersion = pkg.version;
      } catch { /* explicit unavailable above */ }
      const commit = (process.env.GIT_COMMIT || '').trim();
      return [
        `🏷️ <b>AetherQuant trading-worker</b>`,
        `Version: ${tgEsc(pkgVersion)} · Node: ${tgEsc(process.version)}`,
        `Commit: ${commit ? `<code>${tgEsc(commit)}</code>` : 'unavailable (GIT_COMMIT not set)'}`,
        `Mode: PAPER (live trading off) · Uptime: ${tgUptime()}`
      ].join('\n');
    },

    kill() {
      try {
        const st = paperTrader.triggerEmergencyShutdown('Kill switch via Telegram /kill');
        return [
          `🛑 <b>Kill switch engaged — PAPER</b>`,
          `Trading halted and paused; circuit breaker triggered.`,
          `Open positions: ${st.positions.length} (kill does not flatten — use /flatten to close) · Pending limits: ${(st.pendingLimitOrders || []).length}`,
          `Use /resetbreakers to clear when ready.`
        ].join('\n');
      } catch (err) {
        return `⚠️ Kill switch failed: ${tgErrText(err)}`;
      }
    },

    resetBreakers() {
      try {
        const st = paperTrader.resetCircuitBreaker();
        return `✅ <b>Circuit breakers reset — PAPER</b>\nBreaker cleared, pause lifted. Bot: ${st.running ? 'running' : 'stopped'} · Equity: $${tgNum(st.equity)} · Open positions: ${st.positions.length}.`;
      } catch (err) {
        return `⚠️ Reset breakers failed: ${tgErrText(err)}`;
      }
    },

    async flatten() {
      try {
        const res = await paperTrader.flattenAll('Manual flatten via Telegram');
        return `${res.ok ? '🧹' : '⚠️'} <b>Flatten — PAPER</b>\n${tgEsc(res.text)}`;
      } catch (err) {
        return `⚠️ Flatten failed: ${tgErrText(err)}`;
      }
    },

    async closePosition(symbolArg: string) {
      const symbol = tgNormalizeSymbol(symbolArg);
      if (!symbol) return '⚠️ Usage: /close &lt;symbol&gt; e.g. /close BTC';
      try {
        const res = await paperTrader.closePositionManual(symbol, 'Manual close via Telegram');
        return `${res.ok ? '✅' : '⚠️'} ${tgEsc(res.text)}`;
      } catch (err) {
        return `⚠️ Close failed for <b>${tgEsc(symbol)}</b>: ${tgErrText(err)}`;
      }
    },

    pending() {
      const pending = paperTrader.getState().pendingLimitOrders || [];
      if (!pending.length) return '⏳ <b>Pending limit orders</b>\nNone.';
      return [
        `⏳ <b>Pending limit orders</b> (${pending.length})`,
        ...pending.map((o, i) =>
          `#${i + 1} ${tgEsc(o.side)} <b>${tgEsc(o.symbol)}</b> grade ${tgEsc(o.grade)} · limit ${tgFmtPrice(o.symbol, o.plan.limitPrice)} · SL ${tgFmtPrice(o.symbol, o.plan.stopLoss)} · TP ${tgFmtPrice(o.symbol, o.plan.takeProfit)} · waited ${o.barCounter}/${o.plan.expiryBars} bars`
        ),
        `Cancel: /cancelpending &lt;#|symbol|all&gt;`
      ].join('\n');
    },

    cancelPending(id?: string) {
      try {
        const raw = String(id ?? '').trim();
        const target = !raw || /^\d+$/.test(raw) || raw.toLowerCase() === 'all'
          ? (raw || undefined)
          : (tgNormalizeSymbol(raw) || raw);
        const res = paperTrader.cancelPendingLimitOrders(target);
        return `${res.ok ? '✅' : '⚠️'} ${tgEsc(res.text)}`;
      } catch (err) {
        return `⚠️ Cancel pending failed: ${tgErrText(err)}`;
      }
    },

    async price(symbolArg: string) {
      const st = paperTrader.getState();
      const symbol = tgNormalizeSymbol(symbolArg) || st.symbol;
      const inst = resolveInstrument(symbol);
      let live: number | null = null;
      try { live = await exchange.fetchFastPrice(symbol); } catch { live = null; }
      if (live !== null && Number.isFinite(live)) {
        return `💲 <b>${tgEsc(symbol)}</b>: <b>${tgFmtPrice(symbol, live)}</b>${inst ? ` · TV <code>${tgEsc(inst.tvSymbol)}</code> · session ${isSessionOpen(inst) ? 'open' : 'closed'}` : ''}`;
      }
      const cached = st.priceBySymbol?.[symbol];
      if (typeof cached === 'number' && Number.isFinite(cached)) {
        return `⚠️ Live price unavailable for <b>${tgEsc(symbol)}</b>. Last known (may be stale): ${tgFmtPrice(symbol, cached)}.`;
      }
      return `⚠️ Price unavailable for <b>${tgEsc(symbol)}</b> (feed returned nothing, no cached price).`;
    },

    async scan() {
      const st = paperTrader.getState();
      const timeframe = st.timeframe || '1h';
      const symbols = [...new Set((st.watchlist || []).map(s => tgNormalizeSymbol(s)).filter(Boolean) as string[])].slice(0, 6);
      if (!symbols.length) return '⚠️ Scan unavailable: watchlist is empty.';
      type Row = { symbol: string; gradeOrder: number; rank: number; line: string };
      const rows: Row[] = await Promise.all(symbols.map(async (symbol): Promise<Row> => {
        try {
          const ev = await tgEvaluate(symbol, timeframe);
          const top = ev.council.rankedOpportunities?.[0];
          if (!top) {
            return {
              symbol, gradeOrder: 9, rank: -Infinity,
              line: `<b>${tgEsc(symbol)}</b> — no ranked setup · council ${tgEsc(ev.council.action)} ${tgNum(ev.council.consensusScore, 0)} · ${tgFmtPrice(symbol, ev.price)}${ev.orderFlow ? '' : ' · order-flow unavailable'}`
            };
          }
          const side = top.side === 'BUY' ? 'LONG' : 'SHORT';
          const graded = tgGradeSetup(symbol, ev, side, top.entryPrice, top.stopLoss, top.takeProfit);
          return {
            symbol, gradeOrder: TG_GRADE_ORDER[graded.grade] ?? 9, rank: top.rankScore,
            line: `<b>${tgEsc(symbol)}</b> ${side} · Grade <b>${tgEsc(graded.grade)}</b> (${graded.passed}/6)${graded.canOpen ? '' : ' shadow-only'} · rank ${tgNum(top.rankScore, 1)} · entry ${tgFmtPrice(symbol, top.entryPrice)} SL ${tgFmtPrice(symbol, top.stopLoss)} TP ${tgFmtPrice(symbol, top.takeProfit)} · R:R ${tgNum(top.riskRewardRatio)} · council ${tgEsc(ev.council.action)} ${tgNum(ev.council.consensusScore, 0)}${ev.orderFlow ? '' : ' · order-flow unavailable'}`
          };
        } catch (err) {
          return { symbol, gradeOrder: 10, rank: -Infinity, line: `<b>${tgEsc(symbol)}</b> — ⚠️ unavailable: ${tgErrText(err)}` };
        }
      }));
      rows.sort((a, b) => a.gradeOrder - b.gradeOrder || b.rank - a.rank);
      return [
        `🔎 <b>Scan — watchlist top ${symbols.length}</b> ${tgEsc(timeframe)} (PAPER, graded; B/C = shadow-only)`,
        ...rows.map((r, i) => `${i + 1}. ${r.line}`)
      ].join('\n');
    },

    async grade(symbolArg: string, tfArg?: string) {
      const st = paperTrader.getState();
      const symbol = tgNormalizeSymbol(symbolArg) || st.symbol;
      const timeframe = tgTimeframe(tfArg);
      if (!timeframe) return tgBadTf(tfArg);
      try {
        const ev = await tgEvaluate(symbol, timeframe);
        const top = ev.council.rankedOpportunities?.[0];
        const sig = ev.council.signal;
        let side: 'LONG' | 'SHORT' | null = null;
        let entry = ev.price;
        let stopLoss: number | undefined;
        let takeProfit: number | undefined;
        let setupLine: string;
        if (top) {
          side = top.side === 'BUY' ? 'LONG' : 'SHORT';
          entry = top.entryPrice; stopLoss = top.stopLoss; takeProfit = top.takeProfit;
          setupLine = `Top ranked setup: ${side} (${tgEsc(top.family)}) · rank ${tgNum(top.rankScore, 1)} · R:R ${tgNum(top.riskRewardRatio)}`;
        } else if (sig.type === 'BUY' || sig.type === 'SELL') {
          side = sig.type === 'BUY' ? 'LONG' : 'SHORT';
          entry = sig.price > 0 ? sig.price : ev.price;
          stopLoss = sig.stopLoss; takeProfit = sig.takeProfit;
          setupLine = `No ranked setup — grading the council signal side (${side})${stopLoss && takeProfit ? ' with its levels' : '; signal levels unavailable'}.`;
        } else {
          return [
            `🎓 <b>Grade — ${tgEsc(symbol)}</b> ${tgEsc(timeframe)}`,
            `No setup: council is ${tgEsc(ev.council.action)} (${tgNum(ev.council.consensusScore, 0)}, ${tgEsc(ev.council.verdict)}) with no ranked opportunity and no directional signal to grade.`,
            ev.council.vetoReasons.length ? `Veto: ${tgEsc(tgTrunc(ev.council.vetoReasons.join('; '), 260))}` : `Summary: ${tgEsc(tgTrunc(ev.council.summary, 260))}`,
            `Price: ${tgFmtPrice(symbol, ev.price)} · Regime: ${tgEsc(ev.council.regime.regime)}${ev.orderFlow ? '' : ' · order-flow unavailable'}`
          ].join('\n');
        }
        const graded = tgGradeSetup(symbol, ev, side, entry, stopLoss, takeProfit);
        const rr = stopLoss && takeProfit && Math.abs(entry - stopLoss) > 0
          ? Math.abs(takeProfit - entry) / Math.abs(entry - stopLoss) : null;
        return [
          `🎓 <b>Grade — ${tgEsc(symbol)} ${side}</b> ${tgEsc(timeframe)}: <b>${tgEsc(graded.grade)}</b> (${graded.passed}/6 pillars)${graded.canOpen ? ' · can open (paper)' : ' · shadow-only'} · size ×${tgNum(graded.sizeMultiplier)}`,
          setupLine,
          `Entry ${tgFmtPrice(symbol, entry)} · SL ${stopLoss ? tgFmtPrice(symbol, stopLoss) : 'unavailable'} · TP ${takeProfit ? tgFmtPrice(symbol, takeProfit) : 'unavailable'}${rr !== null ? ` · R:R ${tgNum(rr)}` : ''} · mode ${tgEsc(graded.gradeMode)}${ev.orderFlow ? '' : ' · order-flow unavailable'}`,
          ...graded.pillars.map(p =>
            `${p.pass ? '✅' : '❌'} <b>${tgEsc(p.name)}</b>${p.reasons.length ? ` — ${tgEsc(tgTrunc(p.reasons.join('; '), 200))}` : ''}`
          )
        ].join('\n');
      } catch (err) {
        return `⚠️ Grade unavailable for <b>${tgEsc(symbol)}</b> ${tgEsc(timeframe)}: ${tgErrText(err)}`;
      }
    },

    async analysis(symbolArg: string, tfArg?: string) {
      const st = paperTrader.getState();
      const symbol = tgNormalizeSymbol(symbolArg) || st.symbol;
      const timeframe = tgTimeframe(tfArg);
      if (!timeframe) return tgBadTf(tfArg);
      try {
        const ev = await tgEvaluate(symbol, timeframe);
        try {
          const b = await AiTradingAnalyst.generateBriefing({
            symbol,
            signal: ev.council.signal,
            diagnostics: ev.diagnostics,
            regime: ev.council.regime,
            trades: st.trades || [],
            rejections: paperTrader.getRejectedSetups(20),
            initialBalance: st.initialBalance,
            settings: st.settings,
            riskConfig: paperTrader.getRiskConfig(),
            useLlm: false
          });
          return [
            `🧠 <b>Analysis — ${tgEsc(symbol)}</b> ${tgEsc(timeframe)} (PAPER)`,
            tgEsc(tgTrunc(b.marketSummary, 500)),
            `<b>Signal:</b> ${tgEsc(tgTrunc(b.entryExplanation, 500))}`,
            `<b>Rejections:</b> ${tgEsc(tgTrunc(b.rejectionExplanation, 300))}`,
            `<b>Diagnostics:</b> ${tgEsc(tgTrunc(b.recurringMistakes[0] || 'Nominal', 300))}`,
            `Council: ${tgEsc(ev.council.action)} ${tgNum(ev.council.consensusScore, 0)} · ${tgEsc(ev.council.verdict)} · Price ${tgFmtPrice(symbol, ev.price)}`
          ].join('\n');
        } catch {
          return [
            `🧠 <b>Analysis — ${tgEsc(symbol)}</b> ${tgEsc(timeframe)} (analyst briefing unavailable; council summary)`,
            tgEsc(tgTrunc(ev.council.summary, 600)),
            `Council: ${tgEsc(ev.council.action)} ${tgNum(ev.council.consensusScore, 0)} · ${tgEsc(ev.council.verdict)} · Regime ${tgEsc(ev.council.regime.regime)} · Price ${tgFmtPrice(symbol, ev.price)}`
          ].join('\n');
        }
      } catch (err) {
        return `⚠️ Analysis unavailable for <b>${tgEsc(symbol)}</b> ${tgEsc(timeframe)}: ${tgErrText(err)}`;
      }
    },

    async council(symbolArg: string, tfArg?: string) {
      const st = paperTrader.getState();
      const symbol = tgNormalizeSymbol(symbolArg) || st.symbol;
      const timeframe = tgTimeframe(tfArg);
      if (!timeframe) return tgBadTf(tfArg);
      try {
        const ev = await tgEvaluate(symbol, timeframe);
        const c = ev.council;
        const lines = [
          `🏛️ <b>Council — ${tgEsc(symbol)}</b> ${tgEsc(timeframe)}: <b>${tgEsc(c.action)}</b> · consensus ${tgNum(c.consensusScore, 0)} · ${tgEsc(c.verdict)} · risk ×${tgNum(c.riskMultiplier)}`,
          `Regime: ${tgEsc(c.regime.regime)} · Price ${tgFmtPrice(symbol, ev.price)}${ev.orderFlow ? '' : ' · order-flow unavailable'}`,
          tgEsc(tgTrunc(c.summary, 400))
        ];
        if (c.votes.length) {
          lines.push(...c.votes.map(v =>
            `• ${tgEsc(v.agent)}: <b>${tgEsc(v.vote)}</b> ${tgNum(v.confidence, 0)}%${v.veto ? ' 🛑 VETO' : ''} — ${tgEsc(tgTrunc(v.reason, 160))}`
          ));
        } else {
          lines.push('Votes: unavailable (council warming up or degraded).');
        }
        if (c.vetoReasons.length) lines.push(`🛑 Veto: ${tgEsc(tgTrunc(c.vetoReasons.join('; '), 300))}`);
        if (c.supportingAgents.length) lines.push(`Supporting: ${tgEsc(c.supportingAgents.join(', '))}`);
        if (c.opposingAgents.length) lines.push(`Opposing: ${tgEsc(c.opposingAgents.join(', '))}`);
        return lines.join('\n');
      } catch (err) {
        return `⚠️ Council unavailable for <b>${tgEsc(symbol)}</b> ${tgEsc(timeframe)}: ${tgErrText(err)}`;
      }
    },

    watchlist() {
      const st = paperTrader.getState();
      const list = st.watchlist || [];
      return `👁️ <b>Watchlist</b> (${list.length})\n${list.length ? list.map(s => `• ${tgEsc(s)}${s === st.symbol ? ' (active)' : ''}`).join('\n') : '(empty)'}`;
    },

    addWatch(symbolArg: string) {
      const symbol = tgNormalizeSymbol(symbolArg);
      if (!symbol) return '⚠️ Usage: /addwatch &lt;symbol&gt; e.g. /addwatch SOL';
      try {
        const res = paperTrader.updateWatchlist('add', symbol);
        return `${res.ok ? '✅' : '⚠️'} ${tgEsc(res.text)}`;
      } catch (err) {
        return `⚠️ Add to watchlist failed: ${tgErrText(err)}`;
      }
    },

    removeWatch(symbolArg: string) {
      const symbol = tgNormalizeSymbol(symbolArg);
      if (!symbol) return '⚠️ Usage: /removewatch &lt;symbol&gt; e.g. /removewatch SOL';
      try {
        const res = paperTrader.updateWatchlist('remove', symbol);
        return `${res.ok ? '✅' : '⚠️'} ${tgEsc(res.text)}`;
      } catch (err) {
        return `⚠️ Remove from watchlist failed: ${tgErrText(err)}`;
      }
    },

    expectancy() {
      try {
        const stats = paperTrader.getExpectancyStats();
        const t = stats.totals;
        const pf = t.profitFactor === null
          ? (t.trades > 0 ? 'n/a (no losses)' : 'unavailable')
          : tgNum(t.profitFactor);
        const buckets = [...stats.buckets].sort((a, b) => b.trades - a.trades).slice(0, 8);
        const sh = stats.shadows;
        const lines = [
          `📐 <b>Expectancy — PAPER</b> · grade mode ${tgEsc(stats.gradeMode)}`,
          t.trades > 0
            ? `Closed: ${t.trades} · Win rate ${tgNum(t.winRate * 100, 1)}% · Expectancy ${tgSigned(t.expectancyR, 3)}R · Total ${tgSigned(t.totalR)}R · PF ${pf}`
            : 'Closed: 0 — expectancy unavailable until paper trades close.',
          `Disabled buckets: ${stats.disabledBuckets.length ? tgEsc(stats.disabledBuckets.join(', ')) : 'none'}`,
          `Shadows: ${sh.total} total · ${sh.open} open · ${sh.resolved} resolved${sh.resolved > 0 ? ` · shadow expectancy ${tgSigned(sh.overall.expectancyR, 3)}R` : ' · shadow expectancy unavailable (none resolved)'}`
        ];
        if (buckets.length) {
          lines.push('<b>Buckets</b> (family|grade|session):');
          lines.push(...buckets.map(b =>
            `• ${tgEsc(b.key)}: ${b.trades} trades · ${tgSigned(b.expectancyR, 3)}R · PF ${b.profitFactor === null ? 'n/a' : tgNum(b.profitFactor)}${b.disabled ? ' 🛑 disabled' : ''}`
          ));
        }
        if (stats.loadWarning) lines.push(`⚠️ ${tgEsc(tgTrunc(stats.loadWarning, 200))}`);
        return lines.join('\n');
      } catch (err) {
        return `⚠️ Expectancy unavailable: ${tgErrText(err)}`;
      }
    },

    shadow(n?: number) {
      const limit = Math.min(30, Math.max(1, Math.floor(Number(n) || 10)));
      try {
        const open = paperTrader.getOpenShadows(limit);
        if (!open.length) return '👻 <b>Open shadows</b>\nNone — no B/C or gated setups are being shadow-tracked right now.';
        return [
          `👻 <b>Open shadows</b> (${open.length} shown)`,
          ...open.map(s => {
            const recorded = typeof s.recordedAt === 'number' ? s.recordedAt : Date.parse(String(s.recordedAt));
            const age = Number.isFinite(recorded) && recorded > 0 ? ` · ${tgAge(Date.now() - recorded)} ago` : '';
            return `• <b>${tgEsc(s.symbol)}</b> ${tgEsc(s.direction)} grade ${tgEsc(s.grade)} · entry ${tgFmtPrice(s.symbol, s.entry)} SL ${tgFmtPrice(s.symbol, s.stopLoss)} TP ${tgFmtPrice(s.symbol, s.takeProfit)}${age} — ${tgEsc(tgTrunc(s.reason, 140))}`;
          })
        ].join('\n');
      } catch (err) {
        return `⚠️ Shadows unavailable: ${tgErrText(err)}`;
      }
    },

    async backtest(symbolArg: string, tfArg?: string, strategyArg?: string) {
      const st = paperTrader.getState();
      const symbol = tgNormalizeSymbol(symbolArg) || st.symbol;
      const timeframe = tgTimeframe(tfArg);
      if (!timeframe) return tgBadTf(tfArg);
      const wanted = String(strategyArg || st.strategyId).trim().toLowerCase();
      const meta = STRATEGY_CATALOG.find(s => s.id.toLowerCase() === wanted);
      if (!meta) {
        return `⚠️ Unknown strategy <code>${tgEsc(strategyArg)}</code>. Allowed: ${STRATEGY_CATALOG.map(s => tgEsc(s.id)).join(', ')}.`;
      }
      if (telegramBacktestRunning) return '⏳ A backtest is already running — try again when it finishes.';
      telegramBacktestRunning = true;
      try {
        const candles = await exchange.fetchCandles(symbol, timeframe, 500);
        if (!candles || candles.length < 50) {
          return `⚠️ Backtest unavailable for <b>${tgEsc(symbol)}</b> ${tgEsc(timeframe)}: only ${candles?.length ?? 0} candles returned (need 50+).`;
        }
        const settings = st.settings;
        const engine = new BacktestEngine(
          createStrategy(meta.id, settings),
          settings.initialBalance,
          settings.riskPerTradePercent,
          settings.useTrailingStop,
          { feeBps: settings.feeBps, slippageBps: settings.slippageBps, spreadBps: settings.spreadBps },
          settings
        );
        const r = engine.run(candles, symbol);
        return [
          `🧪 <b>Backtest — ${tgEsc(symbol)}</b> ${tgEsc(timeframe)} · ${tgEsc(meta.name)}`,
          `Candles: ${candles.length} (cap 500) · Trades: ${r.totalTrades} (${r.winningTrades}W/${r.losingTrades}L) · Win rate ${tgNum(r.winRate, 1)}%`,
          `Net PnL: ${tgSigned(r.totalPnl)} (${tgSigned(r.totalPnlPercent)}%) · Final $${tgNum(r.finalBalance)} from $${tgNum(r.initialBalance)}`,
          `PF: ${tgNum(r.profitFactor)} · Max DD: ${tgNum(r.maxDrawdownPercent)}% · Sharpe: ${tgNum(r.sharpeRatio)} · Expectancy/trade: $${tgSigned(r.expectancy)}`,
          `Fees: $${tgNum(r.totalFeesPaid)} · Slippage: $${tgNum(r.totalSlippageCost)}`,
          `Backtest only — not a promise of future returns. Paper mode unchanged.`
        ].join('\n');
      } catch (err) {
        return `⚠️ Backtest failed for <b>${tgEsc(symbol)}</b> ${tgEsc(timeframe)}: ${tgErrText(err)}`;
      } finally {
        telegramBacktestRunning = false;
      }
    },

    settings() {
      const st = paperTrader.getState();
      const current = st.settings as unknown as Record<string, unknown>;
      const lines = Object.entries(SETTING_SPECS).map(([key, spec]) => {
        const v = current[key];
        return `• <code>${tgEsc(key)}</code> (${tgEsc(spec.label)}): <b>${v === undefined ? 'unavailable' : tgEsc(String(v))}</b>`;
      });
      return [
        `⚙️ <b>Settings — PAPER</b> · ${tgEsc(st.symbol)} ${tgEsc(st.timeframe)} · ${tgEsc(st.strategyName)}`,
        ...lines,
        `Change: /set &lt;key&gt; &lt;value&gt; (risk-raising changes need confirmation).`
      ].join('\n');
    },

    validateSetting(key: string, value: string) {
      const mappedKey = String(key ?? '').trim() === 'riskPercent' ? 'riskPerTradePercent' : key;
      const current = paperTrader.getState().settings as unknown as Record<string, unknown>;
      return validateTelegramSetting(mappedKey, value, current);
    },

    applySetting(key: string, value: unknown) {
      const mappedKey = String(key ?? '').trim() === 'riskPercent' ? 'riskPerTradePercent' : key;
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        return `⚠️ Invalid value for <code>${tgEsc(key)}</code> — nothing changed.`;
      }
      try {
        const current = paperTrader.getState().settings as unknown as Record<string, unknown>;
        const validation = validateTelegramSetting(mappedKey, value, current);
        if (!validation.ok) return `⚠️ ${tgEsc(validation.error)} — nothing changed.`;
        const { settings: next } = paperTrader.applySettingsPatch(
          { [validation.key]: validation.value } as Partial<StrategySettings>
        );
        const appliedValue = (next as unknown as Record<string, unknown>)[validation.key];
        if (String(appliedValue) !== String(validation.value)) {
          return `⚠️ <code>${tgEsc(validation.key)}</code> was not applied (patch rejected/clamped by worker): still <b>${tgEsc(String(appliedValue ?? 'unavailable'))}</b>.`;
        }
        return `✅ <b>${tgEsc(validation.label)}</b> (<code>${tgEsc(validation.key)}</code>): ${tgEsc(String(validation.oldValue ?? 'unavailable'))} → <b>${tgEsc(String(appliedValue))}</b>${validation.clamped ? ' (clamped to allowed range)' : ''} — PAPER settings updated.`;
      } catch (err) {
        return `⚠️ Apply setting failed: ${tgErrText(err)} — nothing changed.`;
      }
    },

    strategy(arg?: string) {
      const st = paperTrader.getState();
      const wanted = String(arg ?? '').trim().toLowerCase();
      if (wanted) {
        const meta = STRATEGY_CATALOG.find(s => s.id.toLowerCase() === wanted || s.name.toLowerCase() === wanted);
        if (!meta) return `⚠️ Unknown strategy <code>${tgEsc(arg)}</code>. Allowed: ${STRATEGY_CATALOG.map(s => tgEsc(s.id)).join(', ')}.`;
        return `🧩 <b>${tgEsc(meta.name)}</b> (<code>${tgEsc(meta.id)}</code>)${meta.id === st.strategyId ? ' — current' : ''}\n${tgEsc(meta.description)}`;
      }
      return [
        `🧩 <b>Strategies</b> (current: <code>${tgEsc(st.strategyId)}</code>)`,
        ...STRATEGY_CATALOG.map(s =>
          `${s.id === st.strategyId ? '▶️' : '•'} <code>${tgEsc(s.id)}</code> — ${tgEsc(s.name)}`
        ),
        `Switch: /setstrategy &lt;id&gt;`
      ].join('\n');
    },

    setStrategy(id: string) {
      const wanted = String(id ?? '').trim().toLowerCase();
      const meta = STRATEGY_CATALOG.find(s => s.id.toLowerCase() === wanted);
      if (!meta) {
        return `⚠️ Unknown strategy <code>${tgEsc(id)}</code>. Allowed: ${STRATEGY_CATALOG.map(s => tgEsc(s.id)).join(', ')}.`;
      }
      try {
        const before = paperTrader.getState();
        const after = paperTrader.configure({ strategyId: meta.id });
        return `✅ Strategy: <code>${tgEsc(before.strategyId)}</code> → <b>${tgEsc(after.strategyName)}</b> (<code>${tgEsc(after.strategyId)}</code>) — PAPER.`;
      } catch (err) {
        return `⚠️ Set strategy failed: ${tgErrText(err)}`;
      }
    },

    addAlert(symbolArg: string, direction: 'above' | 'below', alertPrice: number, chatId: string) {
      const symbol = tgNormalizeSymbol(symbolArg);
      if (!symbol) return '⚠️ Usage: /alert &lt;symbol&gt; &lt;above|below&gt; &lt;price&gt;';
      if (direction !== 'above' && direction !== 'below') {
        return `⚠️ Alert direction must be <code>above</code> or <code>below</code>, got <code>${tgEsc(direction)}</code>.`;
      }
      if (!Number.isFinite(alertPrice) || alertPrice <= 0) {
        return `⚠️ Alert price must be a positive number, got <code>${tgEsc(String(alertPrice))}</code>.`;
      }
      try {
        const alert = telegramAlertStore.add({ symbol, direction, price: alertPrice, chatId });
        return `🔔 Alert set: <b>${tgEsc(alert.symbol)}</b> ${tgEsc(alert.direction)} <b>${tgFmtPrice(alert.symbol, alert.price)}</b> · id <code>${tgEsc(alert.id)}</code> (checked every 20s, fires once).`;
      } catch (err) {
        return `⚠️ Add alert failed: ${tgErrText(err)}`;
      }
    },

    listAlerts(chatId: string) {
      try {
        const alerts = telegramAlertStore.list(chatId);
        if (!alerts.length) return '🔔 <b>Price alerts</b>\nNone set. Add: /alert &lt;symbol&gt; &lt;above|below&gt; &lt;price&gt;';
        return [
          `🔔 <b>Price alerts</b> (${alerts.length})`,
          ...alerts.map(a =>
            `• <code>${tgEsc(a.id)}</code> <b>${tgEsc(a.symbol)}</b> ${tgEsc(a.direction)} ${tgFmtPrice(a.symbol, a.price)} · set ${tgAge(Date.now() - a.createdAt)} ago`
          ),
          `Delete: /delalert &lt;id&gt;`
        ].join('\n');
      } catch (err) {
        return `⚠️ List alerts failed: ${tgErrText(err)}`;
      }
    },

    deleteAlert(id: string, chatId: string) {
      try {
        const removed = telegramAlertStore.remove(String(id ?? '').trim(), chatId);
        return removed
          ? `✅ Alert <code>${tgEsc(id)}</code> deleted.`
          : `⚠️ No alert <code>${tgEsc(id)}</code> found for this chat.`;
      } catch (err) {
        return `⚠️ Delete alert failed: ${tgErrText(err)}`;
      }
    }
  };
}

/** 20s price-alert checker: configured chat only, never crashes the server. */
async function checkTelegramPriceAlerts(): Promise<void> {
  if (telegramAlertCheckRunning) return;
  telegramAlertCheckRunning = true;
  try {
    const symbols = [...new Set(telegramAlertStore.list().map(a => a.symbol))];
    if (!symbols.length) return;
    const priceBySymbol: Record<string, number> = {};
    await Promise.all(symbols.map(async symbol => {
      try {
        const px = await exchange.fetchFastPrice(symbol);
        if (px !== null && Number.isFinite(px)) priceBySymbol[symbol] = px;
      } catch { /* symbol skipped this round; alert stays armed */ }
    }));
    if (!Object.keys(priceBySymbol).length) return;
    const triggered = telegramAlertStore.checkPrices(priceBySymbol);
    for (const alert of triggered) {
      const current = priceBySymbol[alert.symbol];
      await telegramNotifier.sendFormattedHtml(
        `🔔 <b>Price alert — ${tgEsc(alert.symbol)}</b>\n${tgEsc(alert.symbol)} is now <b>${tgFmtPrice(alert.symbol, current)}</b> (${tgEsc(alert.direction)} your ${tgFmtPrice(alert.symbol, alert.price)} alert, id <code>${tgEsc(alert.id)}</code>).`,
        `price-alert:${alert.id}`,
        24 * 60 * 60 * 1000
      ).catch(() => null);
    }
  } catch {
    // Alert checking must never crash the server.
  } finally {
    telegramAlertCheckRunning = false;
  }
}

if (!telegramAlertTimer) {
  telegramAlertTimer = setInterval(() => { void checkTelegramPriceAlerts(); }, 20_000);
  telegramAlertTimer.unref();
}

function buildTelegramCommandContext() {
  return {
    control: buildTelegramControl(),
    getState: () => paperTrader.getState(),
    startBot: () => paperTrader.start(),
    pauseBot: () => paperTrader.pause('Paused via Telegram /pause'),
    resumeBot: () => paperTrader.resume(),
    getAnalystSummary: async () => {
      const st = paperTrader.getState();
      const b = await AiTradingAnalyst.generateBriefing({
        symbol: st.symbol,
        signal: st.lastSignal,
        regime: st.lastMarketRegime,
        trades: st.trades || [],
        rejections: paperTrader.getRejectedSetups(20),
        initialBalance: st.initialBalance,
        settings: st.settings,
        riskConfig: paperTrader.getRiskConfig(),
        useLlm: false
      });
      return [
        `🧠 <b>AI Analyst (${st.symbol})</b>`,
        b.marketSummary,
        `<b>Signal:</b> ${b.entryExplanation}`,
        `<b>Diagnostics:</b> ${b.recurringMistakes[0] || 'Nominal'}`
      ].join('\n');
    },
    askChatAgent: async (message: string, chatId: string) => {
      const history = telegramChatHistories.get(chatId) || [];
      const st = paperTrader.getState();
      const response = await quantChatAgent.respond({
        message,
        symbol: st.symbol,
        timeframe: st.timeframe,
        history
      });
      const updated = [
        ...history,
        { role: 'user' as const, content: message },
        { role: 'assistant' as const, content: response.reply }
      ].slice(-10);
      telegramChatHistories.set(chatId, updated);
      return {
        reply: response.reply,
        symbol: response.symbol,
        timeframe: response.timeframe,
        mode: response.providerLabel || response.mode
      };
    },
    clearChatHistory: (chatId: string) => {
      telegramChatHistories.delete(chatId);
    },
    getPredictionsSummary: async (symbolArg?: string) => {
      const symbols = symbolArg
        ? symbolArg.split(/[,\s]+/).map(s => s.trim()).filter(Boolean)
        : DEFAULT_PREDICTION_ASSETS;
      const report = await assetPredictor.predictBatch(symbols, '1h', { refreshNews: true });
      return formatPreMarketTelegramHtml('Live Multi-Agent Asset Predictions', 0, report);
    },
    getPreMarketSummary: async () => {
      const status = marketOpenNotifier.getStatus();
      const lines = status.sessions.map(s =>
        `• <b>${s.session.label}</b>: ${s.isTradingDay ? (s.minutesUntilOpen > 0 ? `opens in ${s.minutesUntilOpen}m` : 'opened/passed') : 'weekend'} (${s.localTime} ${s.session.timeZone})${s.alreadyNotifiedToday ? ' ✅ notified' : ''}`
      );
      return [
        `🔔 <b>Pre-Market Opening Notifier</b> (${status.enabled ? 'ACTIVE' : 'PAUSED'}, lead ${status.leadMinutes}m)`,
        ...lines
      ].join('\n');
    }
  };
}
const aiConfigStore = new AiConfigStore(DATA_DIR);
const quantChatAgent = new QuantChatAgent(exchange, paperTrader, economicNewsEngine, aiConfigStore);
const dexRiskScorer = new DexRiskScorer();
const dexPoolAggregator = new DexPoolAggregator();
const liveTickStateCache = new Map<string, {
  candles: Candle[];
  open24h: number;
  open24hAt: number;
  lastKlineAt?: number;
  lastAnalytics?: ReturnType<typeof computeMarketAnalytics>;
  lastAnalyticsAt?: number;
  lastAnalyticsPrice?: number;
}>();
const fastPriceCache = new Map<string, { price: number; expiresAt: number }>();
const brainPayloadCache = new Map<string, { data: unknown; expiresAt: number }>();

let prevCpuSnapshot = os.cpus().map(c => ({ ...c.times }));
function sampleCpuUsagePct(): number {
  const cur = os.cpus();
  let idleDiff = 0;
  let totalDiff = 0;
  for (let i = 0; i < cur.length; i++) {
    const c = cur[i].times;
    const p = prevCpuSnapshot[i] || c;
    const idle = c.idle - p.idle;
    const total = (c.user - p.user) + (c.nice - p.nice) + (c.sys - p.sys) + (c.irq - p.irq) + idle;
    idleDiff += Math.max(0, idle);
    totalDiff += Math.max(1, total);
  }
  prevCpuSnapshot = cur.map(c => ({ ...c.times }));
  return Math.max(0, Math.min(100, Number((((totalDiff - idleDiff) / totalDiff) * 100).toFixed(1))));
}

function computeKalmanSeries(candles: Candle[]) {
  if (candles.length === 0) {
    return { series: [], gain: 0.35, posteriorVar: 0.004, nis: 1.0 };
  }
  let x = candles[0].close;
  let p = Math.max(1e-6, Math.pow(candles[0].close * 0.005, 2));
  const series: {
    ts: number;
    price: number;
    filtered: number;
    upper: number;
    lower: number;
    innovation: number;
    zScore: number;
  }[] = [];

  let lastGain = 0.35;
  let nisSum = 0;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const barRange = Math.max(c.high - c.low, c.close * 0.0015);
    const q = Math.pow(barRange * 0.45, 2); // process variance
    const r = Math.pow(barRange * 0.85, 2); // observation noise variance

    const pPred = p + q;
    const innovation = c.close - x;
    const s = pPred + r;
    const k = s > 0 ? pPred / s : 0.35;
    x = x + k * innovation;
    p = (1 - k) * pPred;
    lastGain = k;

    const std = Math.sqrt(Math.max(1e-8, p + r * 0.35));
    const zScore = std > 0 ? innovation / std : 0;
    nisSum += zScore * zScore;

    series.push({
      ts: c.timestamp,
      price: Number(c.close.toFixed(4)),
      filtered: Number(x.toFixed(4)),
      upper: Number((x + 2 * std).toFixed(4)),
      lower: Number((x - 2 * std).toFixed(4)),
      innovation: Number(innovation.toFixed(4)),
      zScore: Number(Math.max(-3.5, Math.min(3.5, zScore)).toFixed(3))
    });
  }

  return {
    series,
    gain: Number(lastGain.toFixed(3)),
    posteriorVar: Number((p / Math.max(1, candles[candles.length - 1].close * candles[candles.length - 1].close)).toFixed(6)),
    nis: Number((nisSum / Math.max(1, candles.length)).toFixed(2))
  };
}

async function resolveFastMarkPrice(sym: string, fallback: number): Promise<number> {
  const cached = fastPriceCache.get(sym);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.price;
  }
  const fetched = await exchange.fetchFastPrice(sym).catch(() => null);
  if (fetched !== null && Number.isFinite(fetched)) {
    fastPriceCache.set(sym, { price: fetched, expiresAt: Date.now() + 1500 });
    return fetched;
  }
  return fallback;
}

async function computeLivePortfolioStats(
  workerState: ReturnType<typeof paperTrader.getState>,
  activeSymbol?: string,
  activePrice?: number
) {
  const priceBySymbol: Record<string, number> = { ...(workerState.priceBySymbol || {}) };
  if (activeSymbol && activePrice !== undefined) {
    priceBySymbol[activeSymbol] = activePrice;
    fastPriceCache.set(activeSymbol, { price: activePrice, expiresAt: Date.now() + 1500 });
  }
  const positions = workerState.positions || (workerState.position ? [workerState.position] : []);

  let totalLocked = 0;
  let totalUnr = 0;
  let totalBasis = 0;
  let markPrice = workerState.lastPrice || activePrice || 0;

  await Promise.all(
    positions.map(async p => {
      const pMark = p.symbol === activeSymbol && activePrice !== undefined
        ? activePrice
        : await resolveFastMarkPrice(p.symbol, priceBySymbol[p.symbol] ?? p.entryPrice);
      priceBySymbol[p.symbol] = pMark;
      if (p.symbol === (activeSymbol || workerState.symbol)) markPrice = pMark;
      const side = p.side || 'LONG';
      const basis = p.amount * p.entryPrice;
      const unr = side === 'LONG' ? (pMark - p.entryPrice) * p.amount : (p.entryPrice - pMark) * p.amount;
      totalBasis += basis;
      totalUnr += unr;
      totalLocked += basis + (p.entryFeePaid || 0) + unr;
    })
  );

  return {
    liveEquity: workerState.cashBalance + totalLocked,
    liveUnrealized: totalUnr,
    liveUnrealizedPct: totalBasis > 0 ? (totalUnr / totalBasis) * 100 : 0,
    markPrice,
    positions,
    priceBySymbol
  };
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1e6) {
        reject(new Error('Request payload too large'));
      }
    });
    req.on('end', () => {
      if (!body.trim()) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        resolve({ rawText: body.trim() });
      }
    });
    req.on('error', reject);
  });
}

function alignSeries(candles: Candle[], values: number[]): { time: number; value: number }[] {
  const offset = candles.length - values.length;
  return values.map((value, idx) => ({
    time: Math.floor(candles[idx + offset].timestamp / 1000),
    value: Number(value.toFixed(4))
  }));
}

function parseSettings(source: Record<string, any>): StrategySettings {
  const num = (v: any, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const parsed: StrategySettings = {
    fastEmaPeriod: Math.max(2, num(source.fastEmaPeriod || source.fastEma || DEFAULT_STRATEGY_SETTINGS.fastEmaPeriod, 0)),
    slowEmaPeriod: Math.max(5, num(source.slowEmaPeriod || source.slowEma || DEFAULT_STRATEGY_SETTINGS.slowEmaPeriod, 0)),
    macroEmaPeriod: Math.max(20, num(source.macroEmaPeriod || source.macroEma || DEFAULT_STRATEGY_SETTINGS.macroEmaPeriod, 0)),
    liquidityLookback: Math.max(5, num(source.liquidityLookback || source.lookback || DEFAULT_STRATEGY_SETTINGS.liquidityLookback, 0)),
    minWickRatio: Math.min(0.9, Math.max(0.05, num(source.minWickRatio || source.minWick || DEFAULT_STRATEGY_SETTINGS.minWickRatio, 0))),
    riskPerTradePercent: Math.min(2, Math.max(0.05, num(source.riskPerTradePercent || source.risk || DEFAULT_STRATEGY_SETTINGS.riskPerTradePercent, 0))),
    riskRewardRatio: Math.max(1.5, num(source.riskRewardRatio || source.rr || DEFAULT_STRATEGY_SETTINGS.riskRewardRatio, 0)),
    useTrailingStop: source.useTrailingStop !== undefined ? String(source.useTrailingStop) !== 'false' && source.useTrailingStop !== false : DEFAULT_STRATEGY_SETTINGS.useTrailingStop,
    trailingStopAtrMult: Math.min(6, Math.max(0.5, num(source.trailingStopAtrMult || source.trailMult || DEFAULT_STRATEGY_SETTINGS.trailingStopAtrMult, 0))),
    tpPercent: Math.min(200, Math.max(0, num(source.tpPercent || 0, 0))),
    slPercent: Math.min(50, Math.max(0, num(source.slPercent || 0, 0))),
    rsiPeriod: Math.min(50, Math.max(4, num(source.rsiPeriod || DEFAULT_STRATEGY_SETTINGS.rsiPeriod, 0))),
    adxPeriod: Math.min(50, Math.max(5, num(source.adxPeriod || DEFAULT_STRATEGY_SETTINGS.adxPeriod, 0))),
    bbPeriod: Math.min(60, Math.max(5, num(source.bbPeriod || DEFAULT_STRATEGY_SETTINGS.bbPeriod, 0))),
    bbStdDev: Math.min(4, Math.max(1, num(source.bbStdDev || DEFAULT_STRATEGY_SETTINGS.bbStdDev, 0))),
    supertrendPeriod: Math.min(50, Math.max(5, num(source.supertrendPeriod || DEFAULT_STRATEGY_SETTINGS.supertrendPeriod, 0))),
    supertrendMultiplier: Math.min(6, Math.max(1, num(source.supertrendMultiplier || DEFAULT_STRATEGY_SETTINGS.supertrendMultiplier, 0))),
    initialBalance: Math.max(100, num(source.initialBalance || DEFAULT_STRATEGY_SETTINGS.initialBalance, 0)),
    feeBps: Math.min(200, Math.max(0, num(source.feeBps ?? DEFAULT_STRATEGY_SETTINGS.feeBps, 0))),
    slippageBps: Math.min(200, Math.max(0, num(source.slippageBps ?? DEFAULT_STRATEGY_SETTINGS.slippageBps, 0))),
    spreadBps: Math.min(100, Math.max(0, num(source.spreadBps ?? DEFAULT_STRATEGY_SETTINGS.spreadBps, 0))),
    maxDailyLossPercent: Math.min(10, Math.max(0.5, num(source.maxDailyLossPercent ?? DEFAULT_STRATEGY_SETTINGS.maxDailyLossPercent, 0))),
    maxDailyTrades: Math.min(50, Math.max(1, num(source.maxDailyTrades ?? DEFAULT_STRATEGY_SETTINGS.maxDailyTrades, 0))),
    maxConsecutiveLosses: Math.min(10, Math.max(1, num(source.maxConsecutiveLosses ?? DEFAULT_STRATEGY_SETTINGS.maxConsecutiveLosses, 0))),
    dailyProfitTargetPercent: Math.min(50, Math.max(0, num(source.dailyProfitTargetPercent ?? DEFAULT_STRATEGY_SETTINGS.dailyProfitTargetPercent, 0))),
    maxOpenPositions: Math.min(5, Math.max(1, num(source.maxOpenPositions ?? DEFAULT_STRATEGY_SETTINGS.maxOpenPositions, 0))),
    lossCooldownMinutes: Math.min(1440, Math.max(0, num(source.lossCooldownMinutes ?? DEFAULT_STRATEGY_SETTINGS.lossCooldownMinutes, 0))),
    minRiskRewardRatio: Math.min(10, Math.max(1.5, num(source.minRiskRewardRatio ?? DEFAULT_STRATEGY_SETTINGS.minRiskRewardRatio, 0))),
    minSetupConfidence: Math.min(95, Math.max(25, num(source.minSetupConfidence ?? DEFAULT_STRATEGY_SETTINGS.minSetupConfidence, 0))),
    maxPortfolioHeatPercent: Math.min(10, Math.max(0.5, num(source.maxPortfolioHeatPercent ?? DEFAULT_STRATEGY_SETTINGS.maxPortfolioHeatPercent, 0))),
    partialTpEnabled: source.partialTpEnabled !== undefined ? String(source.partialTpEnabled) !== 'false' && source.partialTpEnabled !== false : DEFAULT_STRATEGY_SETTINGS.partialTpEnabled,
    partialTpRatio: Math.min(0.5, Math.max(0.2, num(source.partialTpRatio ?? DEFAULT_STRATEGY_SETTINGS.partialTpRatio, 0.4))),
    partialTpR: Math.min(5, Math.max(1.4, num(source.partialTpR ?? DEFAULT_STRATEGY_SETTINGS.partialTpR, 1.6))),
    breakEvenR: Math.min(5, Math.max(1.0, num(source.breakEvenR ?? DEFAULT_STRATEGY_SETTINGS.breakEvenR, 1.2))),
    requireClosedCandle: source.requireClosedCandle !== undefined ? String(source.requireClosedCandle) !== 'false' && source.requireClosedCandle !== false : DEFAULT_STRATEGY_SETTINGS.requireClosedCandle,
    gradeMode: ['a-and-aplus', 'aplus-only', 'off'].includes(String(source.gradeMode)) ? String(source.gradeMode) as StrategySettings['gradeMode'] : DEFAULT_STRATEGY_SETTINGS.gradeMode,
    maxGradeTradesPerDay: Math.min(12, Math.max(1, num(source.maxGradeTradesPerDay ?? DEFAULT_STRATEGY_SETTINGS.maxGradeTradesPerDay, 3))),
    useRetestEntries: source.useRetestEntries !== undefined ? String(source.useRetestEntries) !== 'false' && source.useRetestEntries !== false : DEFAULT_STRATEGY_SETTINGS.useRetestEntries,
    retestExpiryBars: Math.min(48, Math.max(1, num(source.retestExpiryBars ?? DEFAULT_STRATEGY_SETTINGS.retestExpiryBars, 6))),
    timeStopBars: Math.min(200, Math.max(2, num(source.timeStopBars ?? DEFAULT_STRATEGY_SETTINGS.timeStopBars, 16)))
  };
  // Any non-numeric input fell back to 0 above; restore safe defaults for
  // fields where 0 would disable a protection.
  if (!(parsed.riskPerTradePercent > 0)) parsed.riskPerTradePercent = DEFAULT_STRATEGY_SETTINGS.riskPerTradePercent;
  if (!((parsed.maxDailyTrades ?? 0) >= 1)) parsed.maxDailyTrades = DEFAULT_STRATEGY_SETTINGS.maxDailyTrades;
  if (!((parsed.maxOpenPositions ?? 0) >= 1)) parsed.maxOpenPositions = DEFAULT_STRATEGY_SETTINGS.maxOpenPositions;
  if (!((parsed.minRiskRewardRatio ?? 0) >= 1.5)) parsed.minRiskRewardRatio = DEFAULT_STRATEGY_SETTINGS.minRiskRewardRatio;
  if (!(parsed.initialBalance >= 100)) parsed.initialBalance = DEFAULT_STRATEGY_SETTINGS.initialBalance;
  return parsed;
}

function classifyRegime(adx: number, close: number, ema200: number | null) {
  if (adx > 22) {
    if (ema200 !== null && close > ema200) {
      return { regime: 'BULLISH TREND', badge: 'trend-up' };
    }
    if (ema200 !== null && close < ema200) {
      return { regime: 'BEARISH TREND', badge: 'trend-down' };
    }
    return { regime: 'TRENDING', badge: 'trend-up' };
  }
  if (adx < 18) {
    return { regime: 'RANGING / LIQUIDITY PLAY', badge: 'range' };
  }
  return { regime: 'CHOP / SELECTIVE', badge: 'chop' };
}

function computeMarketAnalytics(
  candles: Candle[],
  symbol: string,
  timeframe: string,
  strategyId: StrategyId,
  settings: StrategySettings
) {
  const emaFast = TechnicalIndicators.getEMA(candles, settings.fastEmaPeriod);
  const emaSlow = TechnicalIndicators.getEMA(candles, settings.slowEmaPeriod);
  const emaMacro = TechnicalIndicators.getEMA(candles, settings.macroEmaPeriod);
  const adxList = TechnicalIndicators.getADX(candles, settings.adxPeriod || 14);
  const rsiList = TechnicalIndicators.getRSI(candles, settings.rsiPeriod || 14);
  const atrList = TechnicalIndicators.getATR(candles, 14);
  const vwapList = TechnicalIndicators.getSessionVWAP(candles);
  const bbList = TechnicalIndicators.getBollingerBands(candles, settings.bbPeriod || 20, settings.bbStdDev || 2);
  const macdList = TechnicalIndicators.getMACD(candles, 12, 26, 9);
  const supertrendList = TechnicalIndicators.getSupertrend(
    candles,
    settings.supertrendPeriod || 10,
    settings.supertrendMultiplier || 3
  );

  const strategy = createStrategy(strategyId, settings);
  const signal = strategy.analyze(candles);
  const confluence = ConfluenceEntryEngine.evaluate(candles, symbol, settings);
  const liquidityDiagSignal = strategyId === 'ema_vwap_liquidity'
    ? signal
    : new EmaVwapLiquidityStrategy(settings).analyze(candles);
  const baseDiag = signal.diagnostics || liquidityDiagSignal.diagnostics || confluence.signal.diagnostics;
  const mergedDiagnostics = baseDiag
    ? {
        ...baseDiag,
        verdict: baseDiag.verdict || confluence.verdict,
        redFlags: baseDiag.redFlags?.length ? baseDiag.redFlags : confluence.redFlags,
        caps: baseDiag.caps?.length ? baseDiag.caps : confluence.caps,
        pillarScores: baseDiag.pillarScores || confluence.pillarScores,
        rejectionReasons: baseDiag.rejectionReasons?.length ? baseDiag.rejectionReasons : confluence.rejectionReasons
      }
    : null;

  const latestCandle = candles[candles.length - 1];
  const latestAdx = adxList.length > 0 ? adxList[adxList.length - 1].adx : 0;
  const latestRsi = rsiList.length > 0 ? rsiList[rsiList.length - 1] : 50;
  const latestAtr = atrList.length > 0 ? atrList[atrList.length - 1] : 0;
  const latestMacro = emaMacro.length > 0 ? emaMacro[emaMacro.length - 1] : null;
  const latestVwap = vwapList.length > 0 ? vwapList[vwapList.length - 1].vwap : latestCandle.close;
  const latestMacd = macdList.length > 0 ? macdList[macdList.length - 1] : null;
  const latestSt = supertrendList.length > 0 ? supertrendList[supertrendList.length - 1] : null;
  const regimeInfo = classifyRegime(latestAdx, latestCandle.close, latestMacro);

  return {
    strategyName: strategy.name,
    indicators: {
      emaFast: alignSeries(candles, emaFast),
      emaSlow: alignSeries(candles, emaSlow),
      emaMacro: alignSeries(candles, emaMacro),
      vwap: vwapList.map(v => ({ time: Math.floor(v.timestamp / 1000), value: Number(v.vwap.toFixed(4)) })),
      vwapUpper: vwapList.map(v => ({ time: Math.floor(v.timestamp / 1000), value: Number(v.upper.toFixed(4)) })),
      vwapLower: vwapList.map(v => ({ time: Math.floor(v.timestamp / 1000), value: Number(v.lower.toFixed(4)) })),
      bbUpper: alignSeries(candles, bbList.map(b => b.upper)),
      bbMiddle: alignSeries(candles, bbList.map(b => b.middle)),
      bbLower: alignSeries(candles, bbList.map(b => b.lower)),
      supertrend: supertrendList.map(s => ({ time: Math.floor(s.timestamp / 1000), value: Number(s.value.toFixed(4)) })),
      rsiSeries: alignSeries(candles, rsiList),
      adxSeries: alignSeries(candles, adxList.map(a => a.adx)),
      macdLine: alignSeries(candles, macdList.map(m => m.MACD ?? 0)),
      macdSignal: alignSeries(candles, macdList.map(m => m.signal ?? 0)),
      macdHist: alignSeries(candles, macdList.map(m => m.histogram ?? 0))
    },
    metrics: {
      adx: Number(latestAdx.toFixed(2)),
      rsi: Number(latestRsi.toFixed(2)),
      atr: Number(latestAtr.toFixed(4)),
      ema200: latestMacro ? Number(latestMacro.toFixed(2)) : null,
      vwap: Number(latestVwap.toFixed(2)),
      macdHist: latestMacd?.histogram !== undefined ? Number(latestMacd.histogram.toFixed(4)) : null,
      supertrendTrend: latestSt?.trend || null,
      regime: regimeInfo.regime,
      regimeBadge: regimeInfo.badge
    },
    signal,
    diagnostics: mergedDiagnostics
  };
}

function mergeLatestCandles(base: Candle[], latestBatch: Candle[]): Candle[] {
  const merged = [...base];
  for (const incoming of latestBatch) {
    const last = merged[merged.length - 1];
    if (!last || incoming.timestamp > last.timestamp) {
      merged.push(incoming);
    } else if (incoming.timestamp === last.timestamp) {
      merged[merged.length - 1] = incoming;
    }
  }
  return merged.length > 500 ? merged.slice(-500) : merged;
}

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith('/api/')) return false;

  if (req.method === 'OPTIONS') {
    sendJson(res, 200, { ok: true });
    return true;
  }

  try {
    if (url.pathname === '/api/health' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        exchange: exchange.getExchangeName(),
        streamStats: exchange.getStreamStats(),
        riskState: paperTrader.getRiskSnapshot(),
        remoteDb: remoteDbClient?.getStatus() || null,
        timestamp: Date.now()
      });
      return true;
    }


    if (url.pathname === '/api/quant/expectancy' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, ...paperTrader.getExpectancyStats() });
      return true;
    }

    if (url.pathname === '/api/instruments' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, ...instrumentsPublicJson() });
      return true;
    }

    if (url.pathname === '/api/data/parity-check' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol') || paperTrader.getState().symbol || 'XAU/USD';
      const timeframe = url.searchParams.get('timeframe') || '1h';
      const inst = resolveInstrument(symbol);
      if (!inst) {
        sendJson(res, 400, { ok: false, error: `Unknown instrument: ${symbol}` });
        return true;
      }
      const startedAt = Date.now();
      let source = 'candleSync-ws';
      if (inst.marketType === 'binance_spot' || inst.marketType === 'binance_futures') {
        candleSync.ensureStream(symbol, timeframe);
      }
      let candle = candleSync.getLatest(symbol, timeframe);
      let lastPrice: number | null = null;
      try {
        lastPrice = await exchange.fetchFastPrice(symbol);
      } catch { lastPrice = null; }
      if (!candle) {
        try {
          const klines = await exchange.fetchFastKlines(symbol, timeframe, 2);
          if (klines && klines.length) {
            candleSync.seed(symbol, timeframe, klines);
            candle = candleSync.getLatest(symbol, timeframe);
            source = 'rest-klines';
          }
        } catch { /* explicit unavailable below */ }
      }
      if (!candle && lastPrice === null) source = 'unavailable';
      const snap = orderFlowConnector.getCachedOrRefresh(symbol);
      const report = buildParityReport(inst, symbol, timeframe, {
        candle,
        lastPrice,
        spreadBps: snap ? snap.spreadBps : null,
        latencyMs: Date.now() - startedAt,
        health: candleSync.health(inst, symbol, timeframe),
        sessionOpen: isSessionOpen(inst),
        source
      });
      sendJson(res, 200, { ...report, sync: candleSync.stats(symbol, timeframe) });
      return true;
    }

    if (url.pathname === '/api/system/performance' && req.method === 'GET') {
      sendJson(res, 200, globalPerfMonitor.getReport());
      return true;
    }

    if (url.pathname === '/api/orderflow/status' && req.method === 'GET') {
      sendJson(res, 200, await getOrderflowStatus());
      return true;
    }

    if (url.pathname === '/api/orderflow/snapshot' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol') || paperTrader.getState().symbol || 'BTC/USDT';
      const snap = await orderFlowConnector.fetchSnapshot(symbol);
      sendJson(res, 200, { ok: Boolean(snap), symbol, snapshot: snap });
      return true;
    }

    if (url.pathname === '/api/orderflow/screener' && req.method === 'GET') {
      const watchlist = paperTrader.getState().watchlist || ['XAU/USD', 'BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'BNB/USDT', 'XRP/USDT'];
      const snapshots = await orderFlowConnector.fetchScreenerBatch(watchlist);
      sendJson(res, 200, { ok: true, count: snapshots.length, snapshots });
      return true;
    }

    if (url.pathname === '/api/orderflow/start' && req.method === 'POST') {
      if (!isOrderflowInstalled()) {
        sendJson(res, 400, { error: 'order-flow-screener is not installed. Run npm run orderflow:install first.' });
        return true;
      }
      const alreadyRunning = await probeOrderflowScreener();
      if (!alreadyRunning && (!orderflowProcess || orderflowProcess.killed)) {
        orderflowLastError = null;
        const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
        const script = isOrderflowBuilt() ? 'start' : 'dev';
        const child = spawn(npmBin, ['run', script, '--', '-p', String(ORDERFLOW_PORT)], {
          cwd: ORDERFLOW_DIR,
          windowsHide: true,
          shell: process.platform === 'win32',
          stdio: ['ignore', 'ignore', 'pipe']
        });
        orderflowProcess = child;
        child.stderr?.on('data', chunk => {
          const msg = String(chunk || '').trim();
          if (msg) orderflowLastError = msg.slice(-400);
        });
        child.on('exit', () => {
          if (orderflowProcess === child) orderflowProcess = null;
        });
        for (let i = 0; i < 10; i++) {
          await new Promise(r => setTimeout(r, 500));
          if (await probeOrderflowScreener(800)) break;
        }
      }
      sendJson(res, 200, await getOrderflowStatus());
      return true;
    }

    if (url.pathname === '/api/orderflow/stop' && req.method === 'POST') {
      if (orderflowProcess && !orderflowProcess.killed) {
        orderflowProcess.kill();
        orderflowProcess = null;
      }
      sendJson(res, 200, await getOrderflowStatus());
      return true;
    }

    if (url.pathname === '/api/sync/status' && req.method === 'GET') {
      sendJson(res, 200, {
        syncEnabled: Boolean(SYNC_SECRET),
        remoteDb: remoteDbClient?.getStatus() || null,
        dataDir: DATA_DIR,
        timestamp: Date.now()
      });
      return true;
    }

    if (url.pathname === '/api/sync/export' && req.method === 'GET') {
      if (!SYNC_SECRET) {
        sendJson(res, 403, { error: 'Set SYNC_SECRET environment variable to enable Device DB sync.' });
        return true;
      }
      if (req.headers['authorization'] !== `Bearer ${SYNC_SECRET}`) {
        sendJson(res, 401, { error: 'Unauthorized sync request' });
        return true;
      }
      sendJson(res, 200, exportDataDirBundle(DATA_DIR));
      return true;
    }

    if (url.pathname === '/api/sync/import' && req.method === 'POST') {
      if (!SYNC_SECRET) {
        sendJson(res, 403, { error: 'Set SYNC_SECRET environment variable to enable Device DB sync.' });
        return true;
      }
      if (req.headers['authorization'] !== `Bearer ${SYNC_SECRET}`) {
        sendJson(res, 401, { error: 'Unauthorized sync request' });
        return true;
      }
      const body = await readJsonBody(req);
      const written = importDataDirBundle(DATA_DIR, body);
      paperTrader.reloadFromDisk();
      telegramNotifier.reloadFromDisk();
      aiConfigStore.reloadFromDisk();
      telegramNotifier.startCommandPolling(buildTelegramCommandContext());
      sendJson(res, 200, { ok: true, written });
      return true;
    }

    if (url.pathname === '/api/strategies' && req.method === 'GET') {
      sendJson(res, 200, { strategies: STRATEGY_CATALOG, defaultSettings: DEFAULT_STRATEGY_SETTINGS });
      return true;
    }

    if (url.pathname === '/api/council' && req.method === 'GET') {
      const state = paperTrader.getState();
      const symbol = url.searchParams.get('symbol') || state.symbol || 'XAU/USD';
      const timeframe = url.searchParams.get('timeframe') || state.timeframe || '15m';
      const settings = parseSettings(Object.fromEntries(url.searchParams.entries()));
      const candles = await exchange.fetchCandles(symbol, timeframe, 260);
      const newsSnap = state.newsTradingEnabled !== false
        ? await economicNewsEngine.getMacroSnapshot().catch(() => null)
        : null;
      const council = new MultiAgentTradingCouncil(settings);
      const decision = council.evaluate(candles, symbol, null, newsSnap, true);
      sendJson(res, 200, decision);
      return true;
    }

    if (url.pathname === '/api/market' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol') || 'XAU/USD';
      const timeframe = url.searchParams.get('timeframe') || '1h';
      const strategyId = (url.searchParams.get('strategy') || 'ema_vwap_liquidity') as StrategyId;
      const limit = Math.min(numParam(url.searchParams.get('limit'), 350), 1500);
      const settings = parseSettings(Object.fromEntries(url.searchParams.entries()));

      const [candles, ticker] = await Promise.all([
        exchange.fetchCandles(symbol, timeframe, limit),
        exchange.fetchTicker(symbol)
      ]);

      const analytics = computeMarketAnalytics(candles, symbol, timeframe, strategyId, settings);
      const latestCandle = candles[candles.length - 1];

      sendJson(res, 200, {
        symbol,
        currency: isIndianMarketSymbol(symbol) ? 'INR' : 'USD',
        timeframe,
        strategyId,
        strategyName: analytics.strategyName,
        marketStatus: getMarketSessionStatus(symbol, Date.now()),
        settings,
        candles: candles.map(c => ({
          time: Math.floor(c.timestamp / 1000),
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume
        })),
        indicators: analytics.indicators,
        metrics: analytics.metrics,
        ticker: {
          last: ticker.last ?? latestCandle.close,
          changePercent: ticker.percentage ?? 0,
          high: ticker.high ?? latestCandle.high,
          low: ticker.low ?? latestCandle.low,
          volume: ticker.baseVolume ?? 0
        },
        signal: analytics.signal,
        diagnostics: analytics.diagnostics
      });
      return true;
    }

    if (url.pathname === '/api/live-tick' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol') || 'XAU/USD';
      const timeframe = url.searchParams.get('timeframe') || '1h';
      const strategyId = (url.searchParams.get('strategy') || 'ema_vwap_liquidity') as StrategyId;
      const settings = parseSettings(Object.fromEntries(url.searchParams.entries()));
      const cacheKey = `${symbol}:${timeframe}:${strategyId}`;

      let entry = liveTickStateCache.get(cacheKey);
      const needsKlineRefresh = !entry || !entry.lastKlineAt || (Date.now() - entry.lastKlineAt > 1800);
      const [recentCandles, fastPrice] = await Promise.all([
        needsKlineRefresh ? exchange.fetchFastKlines(symbol, timeframe, 2).catch(() => null) : Promise.resolve(null),
        exchange.fetchFastPrice(symbol).catch(() => null)
      ]);
      if (entry && needsKlineRefresh) entry.lastKlineAt = Date.now();
      if (!entry) {
        const [baseCandles, ticker24h] = await Promise.all([
          exchange.fetchCandles(symbol, timeframe, 260),
          exchange.fetchTicker(symbol).catch(() => null)
        ]);
        const latestClose = baseCandles[baseCandles.length - 1].close;
        const pct = ticker24h?.percentage ?? 0;
        const open24h = pct !== 0 ? latestClose / (1 + pct / 100) : latestClose;
        entry = {
          candles: baseCandles,
          open24h,
          open24hAt: Date.now()
        };
        liveTickStateCache.set(cacheKey, entry);
      } else if (Date.now() - entry.open24hAt > 60000) {
        const ticker24h = await exchange.fetchTicker(symbol).catch(() => null);
        if (ticker24h?.last && ticker24h.percentage !== undefined) {
          entry.open24h = ticker24h.last / (1 + ticker24h.percentage / 100);
          entry.open24hAt = Date.now();
        }
      }

      if (recentCandles && recentCandles.length > 0) {
        entry.candles = mergeLatestCandles(entry.candles, recentCandles);
      }
      const latest = entry.candles[entry.candles.length - 1];
      const livePrice = fastPrice ?? latest.close;

      const liveCandle = {
        time: Math.floor(latest.timestamp / 1000),
        open: latest.open,
        high: Math.max(latest.high, livePrice),
        low: Math.min(latest.low, livePrice),
        close: livePrice,
        volume: latest.volume
      };
      entry.candles[entry.candles.length - 1] = {
        ...latest,
        high: liveCandle.high,
        low: liveCandle.low,
        close: livePrice
      };

      const tTick0 = performance.now();
      const priceMovedEnough = !entry.lastAnalyticsPrice || Math.abs(livePrice - entry.lastAnalyticsPrice) / entry.lastAnalyticsPrice >= 0.0005;
      const analyticsExpired = !entry.lastAnalytics || !entry.lastAnalyticsAt || (Date.now() - entry.lastAnalyticsAt > 1200);
      const analytics = (needsKlineRefresh || priceMovedEnough || analyticsExpired)
        ? globalPerfMonitor.measureSync('calculation', `LiveTickAnalytics(${symbol})`, () =>
            computeMarketAnalytics(entry.candles, symbol, timeframe, strategyId, settings)
          )
        : entry.lastAnalytics!;
      if (needsKlineRefresh || priceMovedEnough || analyticsExpired) {
        entry.lastAnalytics = analytics;
        entry.lastAnalyticsAt = Date.now();
        entry.lastAnalyticsPrice = livePrice;
      }

      paperTrader.updateMarkPriceIncremental(symbol, livePrice);
      const changePercent = entry.open24h > 0 ? ((livePrice - entry.open24h) / entry.open24h) * 100 : 0;

      const workerState = paperTrader.getState();
      const liveStats = await computeLivePortfolioStats(workerState, symbol, livePrice);
      globalPerfMonitor.record('httpApi', performance.now() - tTick0, `GET /api/live-tick (${symbol})`);

      sendJson(res, 200, {
        symbol,
        timeframe,
        timestamp: Date.now(),
        candle: liveCandle,
        ticker: {
          last: livePrice,
          changePercent: Number(changePercent.toFixed(3)),
          high: liveCandle.high,
          low: liveCandle.low,
          volume: liveCandle.volume
        },
        tail: {
          emaFast: analytics.indicators.emaFast[analytics.indicators.emaFast.length - 1] || null,
          emaSlow: analytics.indicators.emaSlow[analytics.indicators.emaSlow.length - 1] || null,
          emaMacro: analytics.indicators.emaMacro[analytics.indicators.emaMacro.length - 1] || null,
          vwap: analytics.indicators.vwap[analytics.indicators.vwap.length - 1] || null,
          vwapUpper: analytics.indicators.vwapUpper[analytics.indicators.vwapUpper.length - 1] || null,
          vwapLower: analytics.indicators.vwapLower[analytics.indicators.vwapLower.length - 1] || null,
          bbUpper: analytics.indicators.bbUpper[analytics.indicators.bbUpper.length - 1] || null,
          bbMiddle: analytics.indicators.bbMiddle[analytics.indicators.bbMiddle.length - 1] || null,
          bbLower: analytics.indicators.bbLower[analytics.indicators.bbLower.length - 1] || null,
          supertrend: analytics.indicators.supertrend[analytics.indicators.supertrend.length - 1] || null,
          rsi: analytics.indicators.rsiSeries[analytics.indicators.rsiSeries.length - 1] || null,
          adx: analytics.indicators.adxSeries[analytics.indicators.adxSeries.length - 1] || null,
          macdLine: analytics.indicators.macdLine[analytics.indicators.macdLine.length - 1] || null,
          macdSignal: analytics.indicators.macdSignal[analytics.indicators.macdSignal.length - 1] || null,
          macdHist: analytics.indicators.macdHist[analytics.indicators.macdHist.length - 1] || null
        },
        metrics: analytics.metrics,
        signal: analytics.signal,
        diagnostics: analytics.diagnostics,
        workerLive: {
          running: workerState.running,
          symbol: workerState.symbol,
          equity: liveStats.liveEquity,
          targetEquity: workerState.targetEquity || 100000,
          maxConcurrentPositions: workerState.maxConcurrentPositions || 5,
          cashBalance: workerState.cashBalance,
          realizedPnl: workerState.realizedPnl,
          winRate: workerState.winRate,
          unrealizedPnl: liveStats.liveUnrealized,
          unrealizedPnlPercent: liveStats.liveUnrealizedPct,
          markPrice: liveStats.markPrice,
          position: workerState.position,
          positions: liveStats.positions,
          priceBySymbol: liveStats.priceBySymbol,
          tradesCount: workerState.trades.length
        }
      });
      return true;
    }

    if (url.pathname === '/api/stream' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol') || 'XAU/USD';
      const timeframe = url.searchParams.get('timeframe') || '1h';
      const strategyId = (url.searchParams.get('strategy') || 'ema_vwap_liquidity') as StrategyId;
      const settings = parseSettings(Object.fromEntries(url.searchParams.entries()));

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*'
      });
      res.write(': connected\n\n');

      let closed = false;
      let cachedCandles = await exchange.fetchCandles(symbol, timeframe, 260);
      let cachedAnalytics = computeMarketAnalytics(cachedCandles, symbol, timeframe, strategyId, settings);
      let isBusy = false;
      let tickCount = 0;

      const pushTick = async () => {
        if (closed || isBusy) return;
        isBusy = true;
        try {
          const prevLen = cachedCandles.length;
          const recentCandles = (await exchange.fetchFastKlines(symbol, timeframe, 2))
            || (await exchange.fetchCandles(symbol, timeframe, 2));
          cachedCandles = mergeLatestCandles(cachedCandles, recentCandles);
          const barRolled = cachedCandles.length !== prevLen;

          if (tickCount % 6 === 0 || barRolled) {
            cachedAnalytics = computeMarketAnalytics(cachedCandles, symbol, timeframe, strategyId, settings);
          }
          tickCount += 1;

          const latest = cachedCandles[cachedCandles.length - 1];
          const livePrice = latest.close;

          const liveCandle = {
            time: Math.floor(latest.timestamp / 1000),
            open: latest.open,
            high: latest.high,
            low: latest.low,
            close: livePrice,
            volume: latest.volume
          };

          const workerState = paperTrader.getState();
          const liveStats = await computeLivePortfolioStats(workerState, symbol, livePrice);

          const payload = {
            symbol,
            timeframe,
            timestamp: Date.now(),
            fastOnly: tickCount % 6 !== 1 && !barRolled,
            candle: liveCandle,
            ticker: {
              last: livePrice,
              high: latest.high,
              low: latest.low,
              volume: latest.volume
            },
            tail: (tickCount % 6 === 1 || barRolled)
              ? {
                  emaFast: cachedAnalytics.indicators.emaFast[cachedAnalytics.indicators.emaFast.length - 1] || null,
                  emaSlow: cachedAnalytics.indicators.emaSlow[cachedAnalytics.indicators.emaSlow.length - 1] || null,
                  emaMacro: cachedAnalytics.indicators.emaMacro[cachedAnalytics.indicators.emaMacro.length - 1] || null,
                  vwap: cachedAnalytics.indicators.vwap[cachedAnalytics.indicators.vwap.length - 1] || null,
                  vwapUpper: cachedAnalytics.indicators.vwapUpper[cachedAnalytics.indicators.vwapUpper.length - 1] || null,
                  vwapLower: cachedAnalytics.indicators.vwapLower[cachedAnalytics.indicators.vwapLower.length - 1] || null,
                  bbUpper: cachedAnalytics.indicators.bbUpper[cachedAnalytics.indicators.bbUpper.length - 1] || null,
                  bbMiddle: cachedAnalytics.indicators.bbMiddle[cachedAnalytics.indicators.bbMiddle.length - 1] || null,
                  bbLower: cachedAnalytics.indicators.bbLower[cachedAnalytics.indicators.bbLower.length - 1] || null,
                  supertrend: cachedAnalytics.indicators.supertrend[cachedAnalytics.indicators.supertrend.length - 1] || null,
                  rsi: cachedAnalytics.indicators.rsiSeries[cachedAnalytics.indicators.rsiSeries.length - 1] || null,
                  adx: cachedAnalytics.indicators.adxSeries[cachedAnalytics.indicators.adxSeries.length - 1] || null,
                  macdLine: cachedAnalytics.indicators.macdLine[cachedAnalytics.indicators.macdLine.length - 1] || null,
                  macdSignal: cachedAnalytics.indicators.macdSignal[cachedAnalytics.indicators.macdSignal.length - 1] || null,
                  macdHist: cachedAnalytics.indicators.macdHist[cachedAnalytics.indicators.macdHist.length - 1] || null
                }
              : null,
            metrics: cachedAnalytics.metrics,
            signal: cachedAnalytics.signal,
            diagnostics: cachedAnalytics.diagnostics,
            workerLive: {
              running: workerState.running,
              symbol: workerState.symbol,
              equity: liveStats.liveEquity,
              cashBalance: workerState.cashBalance,
              realizedPnl: workerState.realizedPnl,
              winRate: workerState.winRate,
              unrealizedPnl: liveStats.liveUnrealized,
              unrealizedPnlPercent: liveStats.liveUnrealizedPct,
              markPrice: liveStats.markPrice,
              position: workerState.position,
              positions: liveStats.positions,
              priceBySymbol: liveStats.priceBySymbol,
              tradesCount: workerState.trades.length
            }
          };

          if (!closed) {
            res.write(`event: tick\ndata: ${JSON.stringify(payload)}\n\n`);
          }
        } catch {
          // Keep stream alive across transient exchange hiccups
        } finally {
          isBusy = false;
        }
      };

      void pushTick();
      const timer = setInterval(() => {
        void pushTick();
      }, 1500);

      req.on('close', () => {
        closed = true;
        clearInterval(timer);
      });
      return true;
    }

    if (url.pathname === '/api/mtf' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol') || 'XAU/USD';
      const activeTf = url.searchParams.get('timeframe') || '1h';
      const customTfs = url.searchParams.get('tfs');
      const tfs = customTfs
        ? customTfs.split(',').map(s => s.trim()).filter(Boolean).slice(0, 6)
        : ['1m', '3m', '5m'].includes(activeTf)
          ? ['1m', '3m', '5m', '15m', '1h']
          : ['15m', '30m', '1h', '4h', '1d'];
      const matrix = await Promise.all(
        tfs.map(async tf => {
          try {
            const candles = await exchange.fetchCandles(symbol, tf, 120);
            const ema9 = TechnicalIndicators.getEMA(candles, 9);
            const ema21 = TechnicalIndicators.getEMA(candles, 21);
            const rsi = TechnicalIndicators.getRSI(candles, 14);
            const adx = TechnicalIndicators.getADX(candles, 14);
            const vwap = TechnicalIndicators.getSessionVWAP(candles);
            const last = candles[candles.length - 1];
            const f = ema9[ema9.length - 1] ?? last.close;
            const s = ema21[ema21.length - 1] ?? last.close;
            const v = vwap[vwap.length - 1]?.vwap ?? last.close;
            const r = rsi[rsi.length - 1] ?? 50;
            const a = adx[adx.length - 1]?.adx ?? 0;

            let bias = 'NEUTRAL';
            if (f > s && last.close >= v) bias = 'BULLISH';
            else if (f < s && last.close < v) bias = 'BEARISH';

            return {
              timeframe: tf,
              bias,
              price: last.close,
              vwap: Number(v.toFixed(2)),
              rsi: Number(r.toFixed(1)),
              adx: Number(a.toFixed(1)),
              aboveVwap: last.close >= v,
              emaBullish: f >= s
            };
          } catch {
            return { timeframe: tf, bias: 'NEUTRAL', price: 0, vwap: 0, rsi: 50, adx: 0, aboveVwap: false, emaBullish: false };
          }
        })
      );
      sendJson(res, 200, { symbol, matrix });
      return true;
    }

    if (url.pathname === '/api/setups/scan' && req.method === 'GET') {
      const timeframe = url.searchParams.get('timeframe') || '1h';
      const marketFilter = (url.searchParams.get('market') || 'all').toLowerCase();
      const settings = parseSettings(Object.fromEntries(url.searchParams.entries()));
      const globalPairs = ['XAU/USD', 'BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'BNB/USDT', 'XRP/USDT'];
      const indiaPairs = INDIAN_INDEX_CATALOG.map(i => i.symbol);
      const pairs = marketFilter === 'india'
        ? indiaPairs
        : marketFilter === 'global'
          ? globalPairs
          : [...globalPairs, ...indiaPairs];
      const model = new EmaVwapLiquidityStrategy(settings);

      const setups = await Promise.all(
        pairs.map(async pair => {
          try {
            const candles = await exchange.fetchCandles(pair, timeframe, 260);
            const sig = model.analyze(candles);
            const last = candles[candles.length - 1];
            return {
              symbol: pair,
              market: isIndianMarketSymbol(pair) ? 'INDIA' : 'GLOBAL',
              currency: isIndianMarketSymbol(pair) ? 'INR' : 'USD',
              timeframe,
              price: last.close,
              signal: sig.type,
              reason: sig.reason,
              diagnostics: sig.diagnostics || null
            };
          } catch (err: any) {
            return {
              symbol: pair,
              market: isIndianMarketSymbol(pair) ? 'INDIA' : 'GLOBAL',
              currency: isIndianMarketSymbol(pair) ? 'INR' : 'USD',
              timeframe,
              price: 0,
              signal: 'HOLD',
              reason: err?.message || 'Unavailable',
              diagnostics: null
            };
          }
        })
      );

      setups.sort((a, b) => (b.diagnostics?.score || 0) - (a.diagnostics?.score || 0));
      sendJson(res, 200, { timeframe, market: marketFilter, setups });
      return true;
    }

    if (url.pathname === '/api/news/macro' && req.method === 'GET') {
      const refresh = url.searchParams.get('refresh') === 'true';
      const snapshot = await economicNewsEngine.getMacroSnapshot(refresh);
      sendJson(res, 200, snapshot);
      return true;
    }

    if (url.pathname === '/api/news/analyze' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const headline = String(body.headline || body.text || '').trim();
      if (!headline) {
        const snapshot = await economicNewsEngine.getMacroSnapshot(true);
        sendJson(res, 200, { snapshot, workerState: paperTrader.getState() });
        return true;
      }
      const autoTrade = Boolean(body.autoTrade);
      const result = await paperTrader.analyzeAndTradeNewsHeadline(headline, autoTrade);
      sendJson(res, 200, result);
      return true;
    }

    if (url.pathname === '/api/predictions' && req.method === 'GET') {
      const rawSymbols = url.searchParams.get('symbols');
      const symbols = rawSymbols
        ? rawSymbols.split(',').map(s => s.trim()).filter(Boolean)
        : DEFAULT_PREDICTION_ASSETS;
      const timeframe = url.searchParams.get('timeframe') || '1h';
      const refreshNews = url.searchParams.get('refresh') === 'true';
      const report = await assetPredictor.predictBatch(symbols, timeframe, { refreshNews });
      sendJson(res, 200, report);
      return true;
    }

    if (url.pathname === '/api/predictions/premarket' && req.method === 'GET') {
      sendJson(res, 200, marketOpenNotifier.getStatus());
      return true;
    }

    if (url.pathname === '/api/predictions/premarket/notify' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const sessionId = body.sessionId ? String(body.sessionId) : undefined;
      const symbols = Array.isArray(body.symbols)
        ? body.symbols.map((s: unknown) => String(s).trim()).filter(Boolean)
        : undefined;
      const force = body.force !== false;
      const record = await marketOpenNotifier.triggerManual(sessionId, symbols, force);
      sendJson(res, 200, record);
      return true;
    }

    if (url.pathname === '/api/predictions/premarket/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const updated = marketOpenNotifier.configure(body);
      sendJson(res, 200, updated);
      return true;
    }

    if (url.pathname === '/api/india/indices' && req.method === 'GET') {
      const indices = await Promise.all(
        INDIAN_INDEX_CATALOG.map(async idx => {
          try {
            const ticker = await exchange.fetchTicker(idx.symbol);
            return {
              ...idx,
              price: ticker.last,
              changePercent: Number((ticker.percentage || 0).toFixed(2)),
              high: ticker.high,
              low: ticker.low,
              currency: 'INR'
            };
          } catch {
            return { ...idx, price: null, changePercent: 0, high: null, low: null, currency: 'INR' };
          }
        })
      );
      sendJson(res, 200, { indices, updatedAt: Date.now() });
      return true;
    }

    if (url.pathname === '/api/tv/analyze' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const input = String(body.urlOrSymbol || body.symbol || 'XAU/USD');
      const parsed = parseTradingViewInput(input);
      const timeframe = body.timeframe || parsed.timeframe || '1h';
      const action = (body.action || 'ANALYZE') as 'BUY' | 'SELL' | 'CLOSE' | 'ANALYZE';

      const workerState = await paperTrader.executeTradingViewSignal({
        symbol: parsed.symbol,
        action,
        timeframe,
        source: 'TradingView URL',
        stopLoss: body.stopLoss !== undefined ? Number(body.stopLoss) : undefined,
        takeProfit: body.takeProfit !== undefined ? Number(body.takeProfit) : undefined,
        slPercent: body.slPercent !== undefined ? Number(body.slPercent) : undefined,
        tpPercent: body.tpPercent !== undefined ? Number(body.tpPercent) : undefined,
        riskRewardRatio: body.riskRewardRatio !== undefined ? Number(body.riskRewardRatio) : undefined,
        useTrailingStop: typeof body.useTrailingStop === 'boolean' ? body.useTrailingStop : undefined
      });

      sendJson(res, 200, {
        parsed,
        timeframe,
        workerState
      });
      return true;
    }

    if (url.pathname === '/api/webhook/tradingview' && req.method === 'POST') {
      const body = await readJsonBody(req);
      let rawSymbol = body.symbol || body.ticker || 'XAU/USD';
      let action = String(body.action || body.side || body.signal || 'ANALYZE').toUpperCase();

      if (body.rawText && !body.symbol) {
        const tokens = String(body.rawText).split(/\s+/);
        if (tokens.length >= 2) {
          action = tokens[0].toUpperCase();
          rawSymbol = tokens[1];
        } else {
          rawSymbol = tokens[0];
        }
      }

      const validAction = ['BUY', 'SELL', 'CLOSE', 'ANALYZE'].includes(action)
        ? (action as 'BUY' | 'SELL' | 'CLOSE' | 'ANALYZE')
        : 'ANALYZE';

      const parsed = parseTradingViewInput(String(rawSymbol));
      const workerState = await paperTrader.executeTradingViewSignal({
        symbol: parsed.symbol,
        action: validAction,
        timeframe: body.timeframe || parsed.timeframe,
        source: 'TradingView Webhook',
        stopLoss: body.stopLoss !== undefined ? Number(body.stopLoss) : undefined,
        takeProfit: body.takeProfit !== undefined ? Number(body.takeProfit) : undefined,
        slPercent: body.slPercent !== undefined ? Number(body.slPercent) : undefined,
        tpPercent: body.tpPercent !== undefined ? Number(body.tpPercent) : undefined,
        riskRewardRatio: body.riskRewardRatio !== undefined ? Number(body.riskRewardRatio) : undefined,
        useTrailingStop: typeof body.useTrailingStop === 'boolean' ? body.useTrailingStop : undefined
      });

      sendJson(res, 200, {
        ok: true,
        received: { symbol: parsed.symbol, action: validAction },
        workerState
      });
      return true;
    }

    if (url.pathname === '/api/backtest' && (req.method === 'GET' || req.method === 'POST')) {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const symbol = body.symbol || url.searchParams.get('symbol') || 'XAU/USD';
      const timeframe = body.timeframe || url.searchParams.get('timeframe') || '1h';
      const strategyId = (body.strategy || url.searchParams.get('strategy') || 'ema_vwap_liquidity') as StrategyId;
      const limit = Math.min(numParam(body.limit || url.searchParams.get('limit'), 500), 1000);
      const settings = parseSettings(body.settings ? { ...body, ...body.settings } : { ...Object.fromEntries(url.searchParams.entries()), ...body });

      const candles = await exchange.fetchCandles(symbol, timeframe, limit);
      const strategy = createStrategy(strategyId, settings);
      const engine = new BacktestEngine(
        strategy,
        settings.initialBalance,
        settings.riskPerTradePercent,
        settings.useTrailingStop,
        { feeBps: settings.feeBps, slippageBps: settings.slippageBps, spreadBps: settings.spreadBps },
        settings
      );
      const result = engine.run(candles, symbol);

      sendJson(res, 200, {
        ...result,
        settings,
        trades: result.trades.map(t => ({
          ...t,
          entryTimeSec: Math.floor(t.entryTime / 1000),
          exitTimeSec: Math.floor(t.exitTime / 1000)
        })),
        equityCurve: result.equityCurve.map(p => ({
          time: Math.floor(p.timestamp / 1000),
          value: p.equity,
          drawdown: p.drawdownPercent ?? 0
        }))
      });
      return true;
    }

    if (url.pathname === '/api/backtest/optimize' && (req.method === 'GET' || req.method === 'POST')) {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const symbol = body.symbol || url.searchParams.get('symbol') || 'XAU/USD';
      const timeframe = body.timeframe || url.searchParams.get('timeframe') || '1h';
      const strategyId = (body.strategy || url.searchParams.get('strategy') || 'alpha_quant') as StrategyId;
      const limit = Math.min(numParam(body.limit || url.searchParams.get('limit'), 600), 1000);
      const folds = Math.min(6, Math.max(2, numParam(body.folds || url.searchParams.get('folds'), 4)));
      const settings = parseSettings(body.settings ? { ...body, ...body.settings } : { ...Object.fromEntries(url.searchParams.entries()), ...body });

      const candles = await exchange.fetchCandles(symbol, timeframe, limit);
      const paramGrid: Array<Partial<StrategySettings>> = Array.isArray(body.paramGrid) && body.paramGrid.length > 0
        ? body.paramGrid
        : [
            { fastEmaPeriod: 9, slowEmaPeriod: 21, riskRewardRatio: 2.0, trailingStopAtrMult: 1.8 },
            { fastEmaPeriod: 9, slowEmaPeriod: 21, riskRewardRatio: 2.5, trailingStopAtrMult: 2.0 },
            { fastEmaPeriod: 12, slowEmaPeriod: 26, riskRewardRatio: 2.5, trailingStopAtrMult: 2.2 },
            { fastEmaPeriod: 8, slowEmaPeriod: 21, riskRewardRatio: 3.0, trailingStopAtrMult: 1.6 }
          ];
      const walkForward = BacktestEngine.optimizeWalkForward(candles, symbol, strategyId, settings, paramGrid, folds);
      const comparison = runStrategyArena(candles, symbol, timeframe, settings);
      sendJson(res, 200, { walkForward, comparison });
      return true;
    }

    if (url.pathname === '/api/backtest/arena' && (req.method === 'GET' || req.method === 'POST')) {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const symbol = body.symbol || url.searchParams.get('symbol') || 'XAU/USD';
      const timeframe = body.timeframe || url.searchParams.get('timeframe') || '1h';
      const limit = Math.min(numParam(body.limit || url.searchParams.get('limit'), 350), 1000);
      const settings = parseSettings(body.settings ? { ...body, ...body.settings } : { ...Object.fromEntries(url.searchParams.entries()), ...body });
      const candles = await exchange.fetchCandles(symbol, timeframe, limit);
      const arena = runStrategyArena(candles, symbol, timeframe, settings);
      sendJson(res, 200, arena);
      return true;
    }

    if (url.pathname === '/api/analytics/performance' && req.method === 'GET') {
      const state = paperTrader.getState();
      const report = PerformanceAnalyticsEngine.analyze(state.trades || [], state.initialBalance || 10000);
      sendJson(res, 200, {
        report,
        tradeIntelligence: paperTrader.getTradeIntelligence(),
        riskState: paperTrader.getRiskSnapshot(),
        riskConfig: paperTrader.getRiskConfig(),
        ordersCount: (state.orders || []).length,
        rejectionsCount: (state.rejectedSetups || []).length
      });
      return true;
    }

    if (url.pathname === '/api/learning/status' && req.method === 'GET') {
      sendJson(res, 200, paperTrader.getLearningCenterState());
      return true;
    }

    if (url.pathname === '/api/learning/experiment' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const state = paperTrader.getState();
      const targetSymbol = String(body.symbol || state.symbol || 'XAU/USD').trim().toUpperCase();
      const tf = String(body.timeframe || state.timeframe || '1h');
      const candles = await exchange.fetchCandles(targetSymbol, tf, 360);
      const evalRes = paperTrader.runLearningExperiment(candles, targetSymbol);
      sendJson(res, 200, {
        experiment: evalRes.experiment,
        recommendedForApproval: evalRes.recommendedForApproval,
        reason: evalRes.reason,
        learningState: paperTrader.getLearningCenterState()
      });
      return true;
    }

    if (url.pathname === '/api/learning/approve' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const versionId = String(body.versionId || '');
      const result = paperTrader.approveChallengerModel(versionId);
      sendJson(res, result.ok ? 200 : 400, { ...result, learningState: paperTrader.getLearningCenterState() });
      return true;
    }

    if (url.pathname === '/api/learning/rollback' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const versionId = String(body.versionId || '');
      const result = paperTrader.rollbackModelVersion(versionId);
      sendJson(res, result.ok ? 200 : 400, { ...result, learningState: paperTrader.getLearningCenterState() });
      return true;
    }

    if (url.pathname === '/api/risk/profile' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const profile = String(body.profile || 'BALANCED').toUpperCase() as any;
      const cfg = paperTrader.setRiskProfile(profile);
      sendJson(res, 200, { ok: true, profile, riskConfig: cfg });
      return true;
    }

    if (url.pathname === '/api/opportunities/rank' && req.method === 'GET') {
      const state = paperTrader.getState();
      const targetSymbol = url.searchParams.get('symbol') || state.symbol || 'XAU/USD';
      const targetTf = url.searchParams.get('timeframe') || state.timeframe || '15m';
      const candles = await exchange.fetchCandles(targetSymbol, targetTf, 250);
      const council = new MultiAgentTradingCouncil(state.settings).evaluate(candles, targetSymbol, null, null, false, {
        equity: state.equity,
        availableCash: state.cashBalance,
        openPositions: state.positions,
        learningState: paperTrader.getLearningCenterState()
      });
      sendJson(res, 200, {
        symbol: targetSymbol,
        timeframe: targetTf,
        regime: council.regime.detailedRegime,
        action: council.action,
        consensusScore: council.consensusScore,
        rankedOpportunities: council.rankedOpportunities,
        supportingAgents: council.supportingAgents,
        opposingAgents: council.opposingAgents,
        newsReport: council.newsReport
      });
      return true;
    }

    if (url.pathname === '/api/analyst/briefing' && req.method === 'GET') {
      const state = paperTrader.getState();
      const targetSymbol = url.searchParams.get('symbol') || state.symbol || 'XAU/USD';
      const useLlm = url.searchParams.get('llm') !== 'false';
      const candles = await exchange.fetchCandles(targetSymbol, state.timeframe, 260).catch(() => []);
      const analytics = candles.length >= 30
        ? computeMarketAnalytics(candles, targetSymbol, state.timeframe, state.strategyId, state.settings)
        : null;
      const regime = candles.length >= 30
        ? MarketIntelligenceEngine.analyze(candles, targetSymbol, {
            adxPeriod: state.settings.adxPeriod,
            macroEmaPeriod: state.settings.macroEmaPeriod
          })
        : state.lastMarketRegime || null;

      const briefing = await AiTradingAnalyst.generateBriefing({
        symbol: targetSymbol,
        signal: analytics?.signal || state.lastSignal,
        diagnostics: analytics?.diagnostics || null,
        regime,
        trades: state.trades || [],
        rejections: paperTrader.getRejectedSetups(40),
        initialBalance: state.initialBalance || 10000,
        settings: state.settings,
        riskConfig: paperTrader.getRiskConfig(),
        useLlm
      });
      sendJson(res, 200, briefing);
      return true;
    }

    if (url.pathname === '/api/chat/ask' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const message = String(body.message || body.rawText || '').trim();
      if (!message) {
        sendJson(res, 400, { error: 'message is required' });
        return true;
      }
      const response = await quantChatAgent.respond({
        message,
        symbol: body.symbol ? String(body.symbol) : undefined,
        timeframe: body.timeframe ? String(body.timeframe) : undefined,
        sessionId: body.sessionId ? String(body.sessionId) : undefined,
        history: Array.isArray(body.history) ? body.history : []
      });
      sendJson(res, 200, response);
      return true;
    }

    if (url.pathname === '/api/chat/stream' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const message = String(body.message || body.rawText || '').trim();
      if (!message) {
        sendJson(res, 400, { error: 'message is required' });
        return true;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*'
      });
      const emit = (ev: unknown) => {
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      };
      try {
        await quantChatAgent.askStream(
          {
            message,
            symbol: body.symbol ? String(body.symbol) : undefined,
            timeframe: body.timeframe ? String(body.timeframe) : undefined,
            sessionId: body.sessionId ? String(body.sessionId) : undefined,
            history: Array.isArray(body.history) ? body.history : []
          },
          emit
        );
      } catch (err: any) {
        emit({ type: 'error', error: err?.message || 'Chat stream failed' });
      } finally {
        res.end();
      }
      return true;
    }

    if (url.pathname === '/api/chat/config' && req.method === 'GET') {
      sendJson(res, 200, aiConfigStore.getPublic());
      return true;
    }

    if (url.pathname === '/api/chat/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const updated = aiConfigStore.update({
        provider: body.provider,
        apiKey: body.apiKey,
        model: body.model,
        baseUrl: body.baseUrl
      });
      sendJson(res, 200, updated);
      return true;
    }

    if (url.pathname === '/api/patterns/scan' && req.method === 'GET') {
      const state = paperTrader.getState();
      const targetSymbol = url.searchParams.get('symbol') || state.symbol || 'XAU/USD';
      const tf = url.searchParams.get('timeframe') || state.timeframe || '15m';
      const candles = await exchange.fetchCandles(targetSymbol, tf, 260);
      const report = PatternAnalyzer.analyze(candles, targetSymbol, tf);
      sendJson(res, 200, report);
      return true;
    }

    if (url.pathname === '/api/worker/risk' && req.method === 'GET') {
      sendJson(res, 200, {
        riskConfig: paperTrader.getRiskConfig(),
        riskState: paperTrader.getRiskSnapshot()
      });
      return true;
    }

    if (url.pathname === '/api/worker/risk' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const updated = paperTrader.updateRiskConfig(body);
      sendJson(res, 200, {
        riskConfig: updated,
        riskState: paperTrader.getRiskSnapshot(),
        state: paperTrader.getState()
      });
      return true;
    }

    if (url.pathname === '/api/worker/pause' && req.method === 'POST') {
      sendJson(res, 200, paperTrader.pause());
      return true;
    }

    if (url.pathname === '/api/worker/resume' && req.method === 'POST') {
      sendJson(res, 200, paperTrader.resume());
      return true;
    }

    if (url.pathname === '/api/worker/emergency-stop' && req.method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 200, paperTrader.triggerEmergencyShutdown(String(body.reason || 'Manual emergency shutdown')));
      return true;
    }

    if (url.pathname === '/api/worker/orders' && req.method === 'GET') {
      const limit = Math.min(200, Math.max(10, numParam(url.searchParams.get('limit'), 50)));
      sendJson(res, 200, { orders: paperTrader.getOrders(limit) });
      return true;
    }

    if (url.pathname === '/api/worker/rejections' && req.method === 'GET') {
      const limit = Math.min(150, Math.max(10, numParam(url.searchParams.get('limit'), 50)));
      sendJson(res, 200, { rejections: paperTrader.getRejectedSetups(limit) });
      return true;
    }

    if (url.pathname === '/api/backtest/walkforward' && (req.method === 'GET' || req.method === 'POST')) {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const symbol = body.symbol || url.searchParams.get('symbol') || 'XAU/USD';
      const timeframe = body.timeframe || url.searchParams.get('timeframe') || '1h';
      const strategyId = (body.strategy || url.searchParams.get('strategy') || 'ema_vwap_liquidity') as StrategyId;
      const limit = Math.min(numParam(body.limit || url.searchParams.get('limit'), 600), 1000);
      const folds = Math.min(6, Math.max(2, numParam(body.folds || url.searchParams.get('folds'), 4)));
      const settings = parseSettings(body.settings ? { ...body, ...body.settings } : { ...Object.fromEntries(url.searchParams.entries()), ...body });

      const candles = await exchange.fetchCandles(symbol, timeframe, limit);
      const strategy = createStrategy(strategyId, settings);
      const engine = new BacktestEngine(
        strategy,
        settings.initialBalance,
        settings.riskPerTradePercent,
        settings.useTrailingStop,
        { feeBps: settings.feeBps, slippageBps: settings.slippageBps, spreadBps: settings.spreadBps },
        settings
      );
      const report = engine.runWalkForward(candles, symbol, folds);
      sendJson(res, 200, report);
      return true;
    }

    if (url.pathname === '/api/dex/analyze' && (req.method === 'GET' || req.method === 'POST')) {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const mint = String(body.mint || url.searchParams.get('mint') || '').trim();
      if (!mint) {
        sendJson(res, 400, { error: 'Solana token mint address is required' });
        return true;
      }
      const report = await dexRiskScorer.analyzeToken(mint, {
        minSafeScore: body.minSafeScore !== undefined ? Number(body.minSafeScore) : undefined,
        minLiquidityUsd: body.minLiquidityUsd !== undefined ? Number(body.minLiquidityUsd) : undefined
      });
      sendJson(res, 200, report);
      return true;
    }

    if (url.pathname === '/api/dex/radar' && req.method === 'GET') {
      const limit = Math.min(25, Math.max(5, numParam(url.searchParams.get('limit'), 16)));
      const tokens = await dexPoolAggregator.fetchTrendingSolanaRadar(limit);
      sendJson(res, 200, { tokens, updatedAt: Date.now() });
      return true;
    }

    if (url.pathname === '/api/alerts/telegram/send-dex' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const mint = String(body.mint || '').trim();
      if (!mint) {
        sendJson(res, 400, { error: 'Solana token mint address is required' });
        return true;
      }
      const report = await dexRiskScorer.analyzeToken(mint);
      const resAlert = await telegramNotifier.notifyDexRiskReport(report, true);
      sendJson(res, 200, { ...resAlert, report });
      return true;
    }

    if (url.pathname === '/api/alerts/telegram/config' && req.method === 'GET') {
      sendJson(res, 200, telegramNotifier.getPublicConfig());
      return true;
    }

    if (url.pathname === '/api/alerts/telegram/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const updated = telegramNotifier.configure({
        enabled: body.enabled,
        botToken: body.botToken,
        chatId: body.chatId,
        minScore: body.minScore,
        cooldownMinutes: body.cooldownMinutes
      });
      telegramNotifier.startCommandPolling(buildTelegramCommandContext());
      sendJson(res, 200, updated);
      return true;
    }

    if (url.pathname === '/api/alerts/telegram/detect' && req.method === 'POST') {
      const result = await telegramNotifier.detectAndPairChatId();
      if (result.ok) {
        telegramNotifier.startCommandPolling(buildTelegramCommandContext());
      }
      sendJson(res, result.ok ? 200 : 400, {
        ...result,
        config: telegramNotifier.getPublicConfig()
      });
      return true;
    }

    if (url.pathname === '/api/alerts/telegram/test' && req.method === 'POST') {
      const result = await telegramNotifier.sendTestMessage();
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }

    if (url.pathname === '/api/alerts/telegram/send-setup' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const symbol = body.symbol || 'XAU/USD';
      const timeframe = body.timeframe || '1h';
      const strategyId = (body.strategyId || 'ema_vwap_liquidity') as StrategyId;
      const settings = parseSettings(body.settings || {});

      const candles = await exchange.fetchCandles(symbol, timeframe, 260);
      const analytics = computeMarketAnalytics(candles, symbol, timeframe, strategyId, settings);
      const latest = candles[candles.length - 1];
      const diag = analytics.diagnostics;

      const sl = analytics.signal.stopLoss ?? diag?.suggestedStopLoss ?? latest.close * 0.99;
      const tp = analytics.signal.takeProfit ?? diag?.suggestedTakeProfit ?? latest.close * 1.025;

      const resAlert = await telegramNotifier.notifyEntrySetup(
        {
          symbol,
          timeframe,
          price: latest.close,
          stopLoss: sl,
          takeProfit: tp,
          reason: analytics.signal.reason,
          candleTimestamp: latest.timestamp,
          diagnostics: diag
        },
        true
      );
      sendJson(res, 200, resAlert);
      return true;
    }

    if (url.pathname === '/api/worker/status' && req.method === 'GET') {
      const state = paperTrader.getState();
      const liveStats = await computeLivePortfolioStats(state);
      state.priceBySymbol = liveStats.priceBySymbol;
      state.unrealizedPnl = liveStats.liveUnrealized;
      state.unrealizedPnlPercent = liveStats.liveUnrealizedPct;
      state.equity = liveStats.liveEquity;
      if (liveStats.markPrice) state.lastPrice = liveStats.markPrice;
      sendJson(res, 200, state);
      return true;
    }

    if (url.pathname === '/api/worker/history' && req.method === 'GET') {
      const state = paperTrader.getState();
      const symFilter = (url.searchParams.get('symbol') || '').trim().toUpperCase();
      const sideFilter = (url.searchParams.get('side') || '').trim().toUpperCase();
      const outcomeFilter = (url.searchParams.get('outcome') || '').trim().toUpperCase();

      const allTrades = state.trades || [];
      const filtered = allTrades.filter(t => {
        const sym = (t.symbol || state.symbol || 'XAU/USD').toUpperCase();
        const side = (t.type || 'LONG').toUpperCase();
        if (symFilter && symFilter !== 'ALL' && sym !== symFilter) return false;
        if (sideFilter && sideFilter !== 'ALL' && side !== sideFilter) return false;
        if (outcomeFilter === 'WIN' && t.pnl <= 0) return false;
        if (outcomeFilter === 'LOSS' && t.pnl > 0) return false;
        return true;
      });

      const wins = filtered.filter(t => t.pnl > 0);
      const losses = filtered.filter(t => t.pnl <= 0);
      const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
      const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
      const byAsset: Record<string, { trades: number; wins: number; pnl: number }> = {};
      for (const t of filtered) {
        const sym = t.symbol || state.symbol || 'XAU/USD';
        if (!byAsset[sym]) byAsset[sym] = { trades: 0, wins: 0, pnl: 0 };
        byAsset[sym].trades += 1;
        if (t.pnl > 0) byAsset[sym].wins += 1;
        byAsset[sym].pnl += t.pnl;
      }

      sendJson(res, 200, {
        trades: filtered,
        totalAllTrades: allTrades.length,
        performanceReport: PerformanceAnalyticsEngine.analyze(filtered, state.initialBalance || 10000),
        summary: {
          totalTrades: filtered.length,
          wins: wins.length,
          losses: losses.length,
          winRate: filtered.length > 0 ? Number(((wins.length / filtered.length) * 100).toFixed(2)) : 0,
          totalRealizedPnl: Number(filtered.reduce((s, t) => s + t.pnl, 0).toFixed(2)),
          totalFeesPaid: Number(filtered.reduce((s, t) => s + (t.feesPaid || 0), 0).toFixed(2)),
          profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : (grossWin > 0 ? 99.9 : 0),
          bestTrade: filtered.length > 0 ? Number(Math.max(...filtered.map(t => t.pnl)).toFixed(2)) : 0,
          worstTrade: filtered.length > 0 ? Number(Math.min(...filtered.map(t => t.pnl)).toFixed(2)) : 0,
          byAsset
        }
      });
      return true;
    }

    if (url.pathname === '/api/worker/brain' && req.method === 'GET') {
      const state = paperTrader.getState();
      const targetSymbol = url.searchParams.get('symbol') || state.symbol || 'XAU/USD';
      const targetTf = url.searchParams.get('timeframe') || state.timeframe || '15m';
      const cacheKey = `${targetSymbol}:${targetTf}:${state.strategyId}:${state.trades.length}:${state.positions.length}:${state.logs.length}`;
      const cached = brainPayloadCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        sendJson(res, 200, cached.data);
        return true;
      }

      const tStart = Date.now();
      const liveStats = await computeLivePortfolioStats(state);
      const [rawCandles, fastMark] = await Promise.all([
        exchange.fetchCandles(targetSymbol, targetTf, 260).catch(() => []),
        resolveFastMarkPrice(targetSymbol, 0).catch(() => 0)
      ]);
      const candles = rawCandles.slice();
      if (candles.length > 0 && fastMark > 0) {
        const tail = candles[candles.length - 1];
        candles[candles.length - 1] = {
          ...tail,
          close: fastMark,
          high: Math.max(tail.high, fastMark),
          low: Math.min(tail.low, fastMark)
        };
      }
      const analytics = candles.length >= 25
        ? computeMarketAnalytics(candles, targetSymbol, targetTf, state.strategyId, state.settings)
        : null;
      const kalman = computeKalmanSeries(candles.slice(-60));
      const orderFlowSnap = orderFlowConnector.getCachedOrRefresh(targetSymbol);
      const council = candles.length >= 48
        ? new MultiAgentTradingCouncil(state.settings).evaluate(candles, targetSymbol, null, null, true, {
            equity: liveStats.liveEquity,
            availableCash: state.cashBalance,
            openPositions: liveStats.positions,
            orderFlow: orderFlowSnap
          })
        : (state.lastCouncilDecision || null);

      const watchlistSyms = (state.watchlist || []).slice(0, 8);
      await Promise.all(
        watchlistSyms.map(async s => {
          if (!liveStats.priceBySymbol[s]) {
            liveStats.priceBySymbol[s] = await resolveFastMarkPrice(s, 0);
          }
        })
      );

      const trades = state.trades || [];
      const wins = trades.filter(t => t.pnl > 0);
      const sortedPnl = trades.map(t => t.pnl).sort((a, b) => a - b);
      const medianPnl = sortedPnl.length > 0 ? sortedPnl[Math.floor(sortedPnl.length / 2)] : 0;
      const avgPnl = trades.length > 0 ? trades.reduce((s, t) => s + t.pnl, 0) / trades.length : 0;

      const oldestTs = trades.length > 0 ? trades[trades.length - 1].entryTime : Date.now() - 3600000;
      const elapsedHrs = Math.max(0.25, (Date.now() - oldestTs) / 3600000);
      const tradesPerHr = Number((trades.length / elapsedHrs).toFixed(1));

      let longUsd = 0;
      let shortUsd = 0;
      const activeByAsset = liveStats.positions.map(p => {
        const mark = liveStats.priceBySymbol[p.symbol] ?? p.entryPrice;
        const notional = p.amount * p.entryPrice;
        const side = p.side || 'LONG';
        const unr = side === 'LONG' ? (mark - p.entryPrice) * p.amount : (p.entryPrice - mark) * p.amount;
        if (side === 'LONG') longUsd += notional;
        else shortUsd += notional;
        return {
          symbol: p.symbol,
          side,
          entryPrice: p.entryPrice,
          markPrice: mark,
          amount: p.amount,
          notionalUsd: Number(notional.toFixed(2)),
          unrealizedPnl: Number(unr.toFixed(2)),
          stopLoss: p.stopLoss,
          takeProfit: p.takeProfit,
          openedAt: p.entryTime,
          reason: `Active ${side} · ${p.manualTargetsLocked ? 'Manual SL/TP Locked' : 'Adaptive Trail'}`
        };
      });

      const grossNotional = longUsd + shortUsd;
      const imbalancePct = grossNotional > 0 ? Number(((Math.abs(longUsd - shortUsd) / grossNotional) * 100).toFixed(2)) : 0;
      const totalNetPnl = Number((state.realizedPnl + liveStats.liveUnrealized).toFixed(2));
      const macroSnapshot = state.lastMacroNews || null;

      const recentKalman = kalman.series[kalman.series.length - 1];
      const spotPrice = recentKalman?.price || liveStats.markPrice || state.lastPrice || 0;
      const fairPrice = recentKalman?.filtered || spotPrice;
      const edgePct = spotPrice > 0 ? Number((((fairPrice - spotPrice) / spotPrice) * 100).toFixed(3)) : 0;

      const riskSnap = paperTrader.getRiskSnapshot();
      const riskCfg = paperTrader.getRiskConfig();
      const worstCaseLossUsd = liveStats.positions.reduce((sum, p) => {
        const side = p.side || 'LONG';
        const mark = liveStats.priceBySymbol[p.symbol] ?? p.entryPrice;
        if (p.stopLoss === undefined) return sum + p.amount * mark * 0.02;
        const stopDist = side === 'LONG' ? Math.max(0, mark - p.stopLoss) : Math.max(0, p.stopLoss - mark);
        return sum + stopDist * p.amount;
      }, 0);
      const worstCasePct = liveStats.liveEquity > 0 ? Number(((worstCaseLossUsd / liveStats.liveEquity) * 100).toFixed(2)) : 0;

      const diag = analytics?.diagnostics || council?.signal?.diagnostics || null;
      const guardChecks = [
        {
          key: 'circuit_breaker',
          name: 'Daily Loss & Kill Switch',
          status: riskSnap.emergencyShutdown || riskSnap.dailyLossLimitHit ? 'FAIL' : 'PASS',
          detail: riskSnap.emergencyShutdown
            ? (riskSnap.killSwitchReason || 'Emergency shutdown active')
            : riskSnap.dailyLossLimitHit
              ? `Daily loss limit (${riskCfg.maxDailyLossPercent}%) hit`
              : `Daily PnL ${riskSnap.dailyPnlPercent >= 0 ? '+' : ''}${riskSnap.dailyPnlPercent}% (limit -${riskCfg.maxDailyLossPercent}%)`
        },
        {
          key: 'portfolio_heat',
          name: 'Portfolio Risk Heat',
          status: riskSnap.portfolioHeatPercent >= riskCfg.maxPortfolioHeatPercent ? 'FAIL' : riskSnap.portfolioHeatPercent >= riskCfg.maxPortfolioHeatPercent * 0.8 ? 'WARN' : 'PASS',
          detail: `${riskSnap.portfolioHeatPercent.toFixed(2)}% / ${riskCfg.maxPortfolioHeatPercent}% max open risk`
        },
        {
          key: 'streak_cooldown',
          name: 'Consecutive Loss Guard',
          status: riskSnap.consecutiveLosses >= riskCfg.maxConsecutiveLosses ? 'FAIL' : riskSnap.consecutiveLosses > 0 ? 'WARN' : 'PASS',
          detail: `${riskSnap.consecutiveLosses} / ${riskCfg.maxConsecutiveLosses} streak`
        },
        {
          key: 'regime_rvol',
          name: 'Regime & Volume Gate',
          status: council && !council.regime.tradeable ? 'FAIL' : 'PASS',
          detail: council ? council.regime.summary : (analytics?.metrics?.regime || 'Scanning')
        }
      ];

      const brainData = {
        updatedAt: Date.now(),
        latencyMs: Date.now() - tStart,
        running: state.running,
        symbol: targetSymbol,
        timeframe: targetTf,
        strategyId: state.strategyId,
        strategyName: analytics?.strategyName || state.strategyName,
        regime: analytics?.metrics?.regime || 'ADAPTIVE SCAN',
        signal: analytics?.signal || state.lastSignal,
        verdictPanel: {
          score: council?.consensusScore ?? diag?.score ?? 50,
          verdict: council?.verdict ?? diag?.verdict ?? 'RISKY',
          action: council?.action ?? analytics?.signal?.type ?? 'HOLD',
          pillarScores: diag?.pillarScores || { trendMacro: 0, valueVwap: 0, liquidityStructure: 0, volumeRvol: 0, mtfMomentum: 0 },
          redFlags: council?.vetoReasons?.length ? council.vetoReasons : (diag?.redFlags || []),
          caps: diag?.caps || [],
          worstCaseLossUsd: Number(worstCaseLossUsd.toFixed(2)),
          worstCasePct,
          openPositionsCount: liveStats.positions.length
        },
        riskSnapshot: riskSnap,
        riskConfig: riskCfg,
        guardChecks,
        rejections: paperTrader.getRejectedSetups(8),
        wallet: {
          equity: Number(liveStats.liveEquity.toFixed(2)),
          cashBalance: Number(state.cashBalance.toFixed(2)),
          realizedPnl: Number(state.realizedPnl.toFixed(2)),
          unrealizedPnl: Number(liveStats.liveUnrealized.toFixed(2)),
          totalNetPnl,
          avgTradePnl: Number(avgPnl.toFixed(2)),
          medianTradePnl: Number(medianPnl.toFixed(2)),
          winRate: trades.length > 0 ? Number(((wins.length / trades.length) * 100).toFixed(1)) : 0,
          tradesPerHr,
          totalTrades: trades.length,
          longExposureUsd: Number(longUsd.toFixed(2)),
          shortExposureUsd: Number(shortUsd.toFixed(2)),
          netDirectionalUsd: Number((longUsd - shortUsd).toFixed(2)),
          imbalancePct,
          matchedBalancePct: Number((100 - imbalancePct).toFixed(1)),
          targetEquity: state.targetEquity || 100000
        },
        fairValue: {
          spotPrice: Number(spotPrice.toFixed(4)),
          fairPrice: Number(fairPrice.toFixed(4)),
          edgePct,
          score: analytics?.signal?.diagnostics?.score ?? analytics?.diagnostics?.score ?? 55,
          rsi: analytics?.metrics?.rsi ?? 50,
          adx: analytics?.metrics?.adx ?? 20,
          atr: analytics?.metrics?.atr ?? 0,
          kalmanGain: kalman.gain,
          posteriorVariance: kalman.posteriorVar,
          nis: kalman.nis
        },
        kalmanSeries: kalman.series,
        candles: candles.slice(-50).map(c => ({
          ts: c.timestamp,
          o: c.open,
          h: c.high,
          l: c.low,
          c: c.close,
          v: c.volume
        })),
        activePositions: activeByAsset,
        recentTrades: trades.slice(0, 14),
        watchlist: watchlistSyms.map(sym => {
          const pos = activeByAsset.find(p => p.symbol === sym);
          const symTrades = trades.filter(t => (t.symbol || state.symbol) === sym);
          const symPnl = symTrades.reduce((s, t) => s + t.pnl, 0) + (pos?.unrealizedPnl || 0);
          return {
            symbol: sym,
            price: liveStats.priceBySymbol[sym] || 0,
            side: pos?.side || 'SCAN',
            notionalUsd: pos?.notionalUsd || 0,
            pnlUsd: Number(symPnl.toFixed(2)),
            tradeCount: symTrades.length
          };
        }),
        macro: macroSnapshot,
        council,
        quant: buildQuantIntelligence({
          symbol: targetSymbol,
          timeframe: targetTf,
          candles,
          council,
          riskSnapshot: riskSnap,
          maxPortfolioHeatPct: riskCfg.maxPortfolioHeatPercent,
          maxDailyLossPct: riskCfg.maxDailyLossPercent,
          kalmanZScore: council?.kalmanZScore ?? (recentKalman?.zScore || 0),
          kalmanFairPrice: fairPrice,
          maxDrawdownPct: PerformanceAnalyticsEngine.analyze(trades, state.initialBalance || 10000).maxDrawdownPercent
        }),
        decisionLogs: (state.logs || []).slice(0, 24)
      };

      brainPayloadCache.set(cacheKey, { data: brainData, expiresAt: Date.now() + 500 });
      sendJson(res, 200, brainData);
      return true;
    }

    if (url.pathname === '/api/system/telemetry' && req.method === 'GET') {
      const totalMem = os.totalmem();
      const freeMem = os.freemem();
      const usedMem = totalMem - freeMem;
      const procMem = process.memoryUsage();
      const cpus = os.cpus();
      const state = paperTrader.getState();
      sendJson(res, 200, {
        timestamp: Date.now(),
        hostname: os.hostname(),
        platform: `${os.platform()} ${os.release()} (${os.arch()})`,
        nodeVersion: process.version,
        cwd: process.cwd(),
        uptimeSec: Math.floor(os.uptime()),
        processUptimeSec: Math.floor(process.uptime()),
        cpu: {
          model: cpus[0]?.model || 'CPU',
          cores: cpus.length,
          usagePct: sampleCpuUsagePct()
        },
        memory: {
          totalMb: Math.round(totalMem / (1024 * 1024)),
          usedMb: Math.round(usedMem / (1024 * 1024)),
          freeMb: Math.round(freeMem / (1024 * 1024)),
          usagePct: Number(((usedMem / Math.max(1, totalMem)) * 100).toFixed(1)),
          processRssMb: Math.round(procMem.rss / (1024 * 1024)),
          heapUsedMb: Math.round(procMem.heapUsed / (1024 * 1024))
        },
        worker: {
          running: state.running,
          symbol: state.symbol,
          timeframe: state.timeframe,
          openPositions: state.positions.length,
          totalTrades: state.trades.length,
          equity: Number(state.equity.toFixed(2))
        }
      });
      return true;
    }

    if (url.pathname === '/api/shell/fs' && req.method === 'GET') {
      const reqPath = url.searchParams.get('path') || process.cwd();
      const resolved = path.resolve(reqPath);
      try {
        const entries = fs.readdirSync(resolved, { withFileTypes: true }).slice(0, 120).map(ent => {
          let size = 0;
          if (!ent.isDirectory()) {
            try { size = fs.statSync(path.join(resolved, ent.name)).size; } catch {}
          }
          return {
            name: ent.name,
            isDir: ent.isDirectory(),
            size
          };
        });
        entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
        sendJson(res, 200, { path: resolved, parent: path.dirname(resolved), entries });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Unable to read directory', path: resolved });
      }
      return true;
    }

    if (url.pathname === '/api/shell/exec' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const rawCmd = String(body.command || '').trim();
      let cwd = path.resolve(String(body.cwd || process.cwd()));
      if (!fs.existsSync(cwd)) cwd = process.cwd();

      if (!rawCmd) {
        sendJson(res, 400, { ok: false, exitCode: 1, stdout: '', stderr: 'Empty command', cwd, durationMs: 0 });
        return true;
      }

      // Handle `cd <path>` natively so working directory persists in the terminal session
      const cdMatch = rawCmd.match(/^cd(?:\s+(.+))?$/i);
      if (cdMatch) {
        const target = (cdMatch[1] || '').trim().replace(/^["']|["']$/g, '');
        const nextDir = target ? path.resolve(cwd, target) : os.homedir();
        if (fs.existsSync(nextDir) && fs.statSync(nextDir).isDirectory()) {
          sendJson(res, 200, { ok: true, exitCode: 0, stdout: `${nextDir}\n`, stderr: '', cwd: nextDir, durationMs: 1 });
        } else {
          sendJson(res, 200, { ok: false, exitCode: 1, stdout: '', stderr: `Directory not found: ${nextDir}\n`, cwd, durationMs: 1 });
        }
        return true;
      }

      const t0 = Date.now();
      const isWin = process.platform === 'win32';
      const shellBin = isWin ? 'cmd.exe' : '/bin/sh';
      const shellArgs = isWin ? ['/c', rawCmd] : ['-c', rawCmd];

      await new Promise<void>(resolve => {
        let stdout = '';
        let stderr = '';
        let settled = false;
        const child = spawn(shellBin, shellArgs, { cwd, windowsHide: true });
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            try { child.kill(); } catch {}
            sendJson(res, 200, {
              ok: false,
              exitCode: 124,
              stdout: stdout.slice(0, 32000),
              stderr: `${stderr}\n[TIMEOUT] Command exceeded 20s limit.`.trim(),
              cwd,
              durationMs: Date.now() - t0
            });
            resolve();
          }
        }, 20000);

        child.stdout.on('data', chunk => {
          if (stdout.length < 32000) stdout += chunk.toString();
        });
        child.stderr.on('data', chunk => {
          if (stderr.length < 16000) stderr += chunk.toString();
        });
        child.on('error', err => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          sendJson(res, 200, { ok: false, exitCode: 1, stdout, stderr: err.message, cwd, durationMs: Date.now() - t0 });
          resolve();
        });
        child.on('close', code => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          sendJson(res, 200, {
            ok: code === 0,
            exitCode: code ?? 0,
            stdout,
            stderr,
            cwd,
            durationMs: Date.now() - t0
          });
          resolve();
        });
      });
      return true;
    }

    if (url.pathname === '/api/worker/configure' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const state = paperTrader.configure({
        symbol: body.symbol,
        timeframe: body.timeframe,
        strategyId: body.strategyId,
        pollIntervalMs: body.pollIntervalMs ? Number(body.pollIntervalMs) : undefined,
        autoRotateMarkets: typeof body.autoRotateMarkets === 'boolean' ? body.autoRotateMarkets : undefined,
        newsTradingEnabled: typeof body.newsTradingEnabled === 'boolean' ? body.newsTradingEnabled : undefined,
        autoSelectStrategy: typeof body.autoSelectStrategy === 'boolean' ? body.autoSelectStrategy : undefined,
        maxConcurrentPositions: body.maxConcurrentPositions ? Number(body.maxConcurrentPositions) : undefined,
        settings: body.settings ? parseSettings(body.settings) : undefined
      });
      sendJson(res, 200, state);
      return true;
    }

    if (url.pathname === '/api/worker/start' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const state = await paperTrader.start({
        symbol: body.symbol,
        timeframe: body.timeframe,
        strategyId: body.strategyId,
        pollIntervalMs: body.pollIntervalMs ? Number(body.pollIntervalMs) : undefined,
        autoRotateMarkets: typeof body.autoRotateMarkets === 'boolean' ? body.autoRotateMarkets : undefined,
        newsTradingEnabled: typeof body.newsTradingEnabled === 'boolean' ? body.newsTradingEnabled : undefined,
        autoSelectStrategy: typeof body.autoSelectStrategy === 'boolean' ? body.autoSelectStrategy : undefined,
        maxConcurrentPositions: body.maxConcurrentPositions ? Number(body.maxConcurrentPositions) : undefined,
        settings: body.settings ? parseSettings(body.settings) : undefined
      });
      sendJson(res, 200, state);
      return true;
    }

    if (url.pathname === '/api/worker/stop' && req.method === 'POST') {
      sendJson(res, 200, paperTrader.stop());
      return true;
    }

    if (url.pathname === '/api/worker/tick' && req.method === 'POST') {
      const state = await paperTrader.tick();
      sendJson(res, 200, state);
      return true;
    }

    if (url.pathname === '/api/worker/reset' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const state = paperTrader.reset(Number(body.initialBalance || 10000));
      sendJson(res, 200, state);
      return true;
    }

    if (url.pathname === '/api/worker/reset-breaker' && req.method === 'POST') {
      sendJson(res, 200, paperTrader.resetCircuitBreaker());
      return true;
    }

    if (url.pathname === '/api/worker/position/tpsl' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const state = paperTrader.updatePositionTargets({
        symbol: body.symbol ? String(body.symbol) : undefined,
        stopLoss: body.stopLoss !== undefined ? Number(body.stopLoss) : undefined,
        takeProfit: body.takeProfit !== undefined ? Number(body.takeProfit) : undefined,
        slPercent: body.slPercent !== undefined ? Number(body.slPercent) : undefined,
        tpPercent: body.tpPercent !== undefined ? Number(body.tpPercent) : undefined,
        riskRewardRatio: body.riskRewardRatio !== undefined ? Number(body.riskRewardRatio) : undefined,
        useTrailingStop: typeof body.useTrailingStop === 'boolean' ? body.useTrailingStop : undefined
      });
      sendJson(res, 200, state);
      return true;
    }

    sendJson(res, 404, { error: 'API endpoint not found' });
    return true;
  } catch (error: any) {
    sendJson(res, 500, { error: error?.message || 'Internal server error' });
    return true;
  }
}

function serveStatic(res: http.ServerResponse, url: URL): void {
  const safePath = path.normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(WEB_DIR, safePath);

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(WEB_DIR, 'index.html');
  }

  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Pragma: 'no-cache'
    });
    res.end(content);
  });
}

export function startServer(port = PORT): http.Server {
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const handled = await handleApi(req, res, reqUrl);
    if (!handled) {
      serveStatic(res, reqUrl);
    }
  });

  const tryListen = (targetPort: number) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        if (require.main === module && process.env.ALLOW_PORT_FALLBACK !== 'true') {
          console.error(`⚠️ Port ${targetPort} already in use. Exiting to prevent duplicate Trading Worker / Telegram alerts.`);
          process.exit(0);
        }
        console.warn(`Port ${targetPort} in use, trying ${targetPort + 1}...`);
        tryListen(targetPort + 1);
      } else {
        throw err;
      }
    });

    server.listen(targetPort, HOST, () => {
      console.log(`\n======================================================`);
      console.log(`📈 Trading Worker + TradingView Quant Dashboard Running!`);
      console.log(`🌐 Dashboard URL: http://localhost:${targetPort} (${HOST})`);
      console.log(`💾 Data Dir:      ${DATA_DIR}`);
      console.log(`🔗 TV Webhook:    http://localhost:${targetPort}/api/webhook/tradingview`);
      console.log(`======================================================\n`);
      if (require.main === module) {
        void paperTrader.autoStartIfEnabled();
        telegramNotifier.startCommandPolling(buildTelegramCommandContext());
        marketOpenNotifier.startScheduler();
      }
    });
  };

  tryListen(port);
  return server;
}

if (require.main === module) {
  (async () => {
    if (remoteDbClient) {
      const pull = await remoteDbClient.pullToLocal(DATA_DIR, 5000);
      if (pull.ok && pull.imported.length > 0) {
        paperTrader.reloadFromDisk();
        telegramNotifier.reloadFromDisk();
        aiConfigStore.reloadFromDisk();
        console.log(`💾 Hydrated from Remote Device DB (${pull.imported.join(', ')})`);
      } else if (!pull.ok) {
        console.warn(`⚠️ Remote Device DB unavailable on boot (${pull.error}) — continuing with local cache.`);
      }
    }
    startServer();
  })();
}
