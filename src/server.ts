import 'dotenv/config';
import http from 'http';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { spawn } from 'child_process';
import { URL } from 'url';
import { ExchangeConnector } from './connectors/exchange';
import { OrderFlowConnector } from './connectors/orderFlowConnector';
import { sharedOrderFlowMcpBridge } from './connectors/orderFlowMcpBridge';
import { INDIAN_INDEX_CATALOG, isIndianMarketSymbol } from './connectors/indianMarket';
import { TechnicalIndicators } from './indicators';
import { BacktestEngine } from './engine/backtester';
import { PaperTrader } from './engine/paperTrader';
import { runStrategyArena } from './engine/strategyArena';
import { PerformanceAnalyticsEngine } from './analytics/performanceEngine';
import { LossAnalyzer } from './engine/lossAnalyzer';
import { createBrokerRouter } from './engine/brokerAdapter';
import { sharedMlSupervisor } from './intelligence/mlEntryGate';
import { listCanonicalInstruments, resolveInstrument } from './config/instruments';
import { sharedCandleSync } from './connectors/candleSync';
import { AiConfigStore } from './analyst/aiConfig';
import { AiTradingAnalyst } from './analyst/aiAnalyst';
import { ChatTurn, QuantChatAgent } from './analyst/chatAgent';
import { PatternAnalyzer } from './analyst/patternAnalyzer';
import { getMarketSessionStatus, MarketIntelligenceEngine } from './intelligence/marketRegime';
import { buildQuantIntelligence } from './intelligence/quantIntelligence';
import { TelegramNotifier } from './notifications/telegram';
import { TelegramCommandCenter, verifyTelegramWebAppInitData, CommandCenterDeps } from './telegram';
import { sharedBrainTelemetry } from './intelligence/brainTelemetry';
import { sharedVortexTelemetry } from './intelligence/vortexTelemetry';
import { formatPreMarketTelegramHtml, MarketOpenNotifier } from './notifications/marketOpenNotifier';
import { AssetPredictor, DEFAULT_PREDICTION_ASSETS } from './intelligence/assetPredictor';
import { createStrategy, EmaVwapLiquidityStrategy, STRATEGY_CATALOG } from './strategies';
import { computeFinrlEnsembleWeights } from './strategies/finrlEnsembleAllocator';
import { forecastPriceHorizons } from './ml/horizonForecaster';
import { ConfluenceEntryEngine } from './engine/confluenceEngine';
import { TradeEntryToolkit } from './engine/tradeEntryToolkit';
import { MultiAgentTradingCouncil } from './agents/tradingCouncil';
import { AgentSkillRegistry } from './agents/skillRegistry';
import { ALL_MTF_TIMEFRAMES, AutonomousMtfCoordinator, MtfTimeframe } from './agents/autonomousMtfAgents';
import { globalPerfMonitor } from './monitoring/perfMonitor';
import { Candle, DEFAULT_STRATEGY_SETTINGS, StrategyId, StrategySettings } from './types';
import { parseTradingViewInput } from './utils/tradingviewParser';
import { registerPersistMirror } from './utils/logger';
import { exportDataDirBundle, importDataDirBundle, RemoteDbClient } from './db/deviceDb';
import { DexPoolAggregator, DexRiskScorer } from './dex';
import { EconomicNewsEngine, sharedMacroIntelBridge } from './news';
import { buildAgentLensPacket, parseAgentLensWebhook } from './intelligence/agentLens';
import { buildMarketIntelligenceCenterSnapshot } from './intelligence/marketIntelligenceCenter';
import { TradeIndicationEngine } from './intelligence/tradeIndicationEngine';
import { TradeDiscoveryEngine } from './intelligence/tradeDiscoveryEngine';
import { sharedIntelligenceMemory } from './intelligence/intelligenceMemory';
import { evaluateIntelligenceImpactAB } from './intelligence/intelligenceBacktester';
import { runBullBearDebate } from './agents/bullBearDebate';
import { runPythonQuantBridge } from './engine/pythonQuantBridge';
import {
  analyzeBankingIntelligence,
  analyzeDerivatives,
  analyzeGlobalMarkets,
  analyzeIndianTechnicals,
  analyzeMarketBreadth,
  analyzeSectorRotation,
  askIndianMarketIntelligenceAgent,
  buildIndianMarketOverview,
  buildNifty50Explorer,
  calculateIndexContribution,
  detectIndianMarketRegime,
  fetchAllIndianIndices,
  fetchIndianEconomicAndNews,
  fetchInstitutionalActivity,
  getAgentIndianIntelligenceContext,
  getNiftySignalConfirmation,
  indianMonitor,
  indiaStore,
  niftyIntelligenceSynthesizer,
  niftyUniverseManager,
  runNiftyIntelligenceResearchBacktest
} from './india';

const PORT = Number(process.env.PORT || 5555);
const HOST = process.env.HOST || '0.0.0.0';
const PROJECT_ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(PROJECT_ROOT, 'web');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(PROJECT_ROOT, 'data'));
const REMOTE_DB_URL = (process.env.REMOTE_DB_URL || '').trim();
const SYNC_SECRET = (process.env.SYNC_SECRET || '').trim();

function resolveDashboardAccessSecret(): string {
  const fromEnv = (process.env.DASHBOARD_ACCESS_SECRET || '').trim();
  if (fromEnv) return fromEnv;
  const secretPath = path.join(DATA_DIR, '.tg_dashboard_secret');
  try {
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf-8').trim();
      if (existing.length >= 32) return existing;
    }
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const DASHBOARD_ACCESS_SECRET = resolveDashboardAccessSecret();

export function verifySignedMobileToken(token: string | null | undefined, secret = DASHBOARD_ACCESS_SECRET): boolean {
  if (!token) return false;
  const parts = String(token).trim().split('.');
  if (parts.length !== 3) return false;
  const [expStr, uidStr, sigHex] = parts;
  if (!/^[0-9a-f]{64}$/i.test(sigHex)) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Math.floor(Date.now() / 1000) > exp) {
    return false;
  }
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(`${expStr}.${uidStr}`)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(sigHex, 'hex'), Buffer.from(expectedHex, 'hex'));
  } catch {
    return false;
  }
}

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isLoopbackDirectRequest(req: http.IncomingMessage): boolean {
  if (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']) {
    return false;
  }
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function authorizeDashboardRequest(
  req: http.IncomingMessage,
  reqUrl: URL
): { allowed: boolean; setAuthCookieToken?: string } {
  if (isLoopbackDirectRequest(req)) {
    return { allowed: true };
  }
  const authHeader = String(req.headers['authorization'] || '');
  if (authHeader.startsWith('Bearer ') && authHeader.slice(7).trim() === DASHBOARD_ACCESS_SECRET) {
    return { allowed: true };
  }
  const tgAuth = reqUrl.searchParams.get('tg_auth');
  if (tgAuth && verifySignedMobileToken(tgAuth)) {
    return { allowed: true, setAuthCookieToken: tgAuth };
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  if (cookies.aq_mobile_auth && verifySignedMobileToken(cookies.aq_mobile_auth)) {
    return { allowed: true };
  }
  return { allowed: false };
}
const ORDERFLOW_PORT = Number(process.env.ORDERFLOW_PORT || 4568);
const ORDERFLOW_DIR = path.join(PROJECT_ROOT, 'order-flow-screener');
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
const telegramCommandCenter = new TelegramCommandCenter(DATA_DIR);
const economicNewsEngine = new EconomicNewsEngine();
const paperTrader = new PaperTrader('binance', DATA_DIR, telegramNotifier, economicNewsEngine);
const brokerRouter = createBrokerRouter(() => {
  const s = paperTrader.getState();
  return { equity: s.equity, cashBalance: s.cashBalance, positions: s.positions, trades: s.trades };
});
const autonomousMtfCoordinator = new AutonomousMtfCoordinator(DATA_DIR);
const assetPredictor = new AssetPredictor(exchange, economicNewsEngine, paperTrader.getState().settings);
const marketOpenNotifier = new MarketOpenNotifier(assetPredictor, telegramNotifier, DATA_DIR);

const telegramChatHistories = new Map<string, ChatTurn[]>();

function buildTelegramCommandCenterDeps(): CommandCenterDeps {
  return {
    getState: () => paperTrader.getState(),
    startBot: () => paperTrader.start(),
    stopBot: () => paperTrader.stop(),
    pauseBot: (mins?: number) => mins ? paperTrader.pauseForMinutes(mins) : paperTrader.pause('Paused via Telegram'),
    resumeBot: () => paperTrader.resume(),
    resetCircuitBreakers: () => paperTrader.resetCircuitBreaker(),
    emergencyStop: (reason: string) => {
      paperTrader.pause(reason);
      return paperTrader.closeAllPositions(reason);
    },
    closeAllPositions: (reason: string) => paperTrader.closeAllPositions(reason),
    closePosition: (sym: string, ratio = 1.0, reason = 'Telegram Close') => paperTrader.closePositionInteractive(sym, ratio, reason),
    moveSlToBreakeven: (sym: string) => paperTrader.moveStopToBreakeven(sym),
    enableTrailingStop: (_sym: string) => paperTrader.configure({ settings: { ...paperTrader.getState().settings, useTrailingStop: true } }),
    updatePositionTpSl: (sym: string, sl?: number, tp?: number) => paperTrader.updatePositionTargets({ symbol: sym, stopLoss: sl, takeProfit: tp }),
    toggleInstrument: (sym: string, enabled?: boolean) => paperTrader.toggleInstrument(sym, enabled),
    setStrategy: (id: StrategyId) => paperTrader.configure({ strategyId: id }),
    updateRiskConfig: patch => paperTrader.updateRiskConfig(patch),
    setApprovalMode: (enabled: boolean) => paperTrader.setApprovalMode(enabled),
    executeManualTrade: (symbol: string, action: 'BUY' | 'SELL', timeframe?: string) =>
      paperTrader.executeTradingViewSignal({ symbol, action, timeframe: timeframe || paperTrader.getState().timeframe, source: 'Telegram Trade Wizard' }),
    resolveHitlProposal: async (id: string, decision: 'APPROVE_FULL' | 'APPROVE_HALF' | 'SKIP') => {
      const mapped = decision === 'APPROVE_FULL' ? 'FULL' : decision === 'APPROVE_HALF' ? 'HALF' : 'SKIP';
      return paperTrader.resolveHitlProposal(id, mapped);
    },
    fetchCandles: (symbol: string, tf: string, limit = 60) => exchange.fetchCandles(symbol, tf, limit),
    scanSetups: async (tf = '1h') => {
      const syms = ['XAU/USD', 'BTC/USDT', 'ETH/USDT', 'SOL/USDT'];
      const out: Array<{ symbol: string; signal: string; price: number; score: number; regime: string }> = [];
      for (const s of syms) {
        const c = await exchange.fetchCandles(s, tf, 150).catch(() => []);
        if (c.length < 30) continue;
        const a = computeMarketAnalytics(c, s, tf, paperTrader.getState().strategyId, paperTrader.getState().settings);
        out.push({ symbol: s, signal: a.signal.type, price: c[c.length - 1].close, score: a.diagnostics?.score ?? 0, regime: a.metrics?.regime || a.diagnostics?.regime || '—' });
      }
      return out;
    },
    analyzeDexMint: (mint: string) => dexRiskScorer.analyzeToken(mint),
    getMacroSummary: async () => {
      const snap = await economicNewsEngine.getMacroSnapshot(false);
      return `Macro Regime: ${snap.overallRegime}\nGold: ${snap.buckets.gold.bias} (${snap.buckets.gold.score})\nCrypto: ${snap.buckets.crypto.bias} (${snap.buckets.crypto.score})\nIndia: ${snap.buckets.india.bias} (${snap.buckets.india.score})`;
    },
    getIndiaSummary: async () => {
      const ctx = buildTelegramCommandContext();
      return ctx.getPreMarketSummary ? ctx.getPreMarketSummary() : 'India summary unavailable';
    },
    runBacktest: async (symbol: string, tf: string, stratId: StrategyId) => {
      const c = await exchange.fetchCandles(symbol, tf, 500);
      const s = createStrategy(stratId, paperTrader.getState().settings);
      const eng = new BacktestEngine(s, 10000, paperTrader.getState().settings.riskPerTradePercent, true, {}, paperTrader.getState().settings);
      return eng.run(c, symbol);
    },
    getLearningState: () => paperTrader.getLearningCenterState(),
    approveChallenger: () => {
      const st = paperTrader.getLearningCenterState();
      if (st.latestChallenger?.versionId) return paperTrader.approveChallengerModel(st.latestChallenger.versionId);
      return { ok: false };
    },
    rollbackChampion: () => {
      const st = paperTrader.getLearningCenterState();
      const prev = st.modelVersions?.[st.modelVersions.length - 2];
      if (prev?.versionId) return paperTrader.rollbackModelVersion(prev.versionId);
      return { ok: false };
    },
    askChatAgent: buildTelegramCommandContext().askChatAgent
  };
}

function buildTelegramCommandContext() {
  return {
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
const brainInflightMap = new Map<string, Promise<unknown>>();
const brainMtfCache = new Map<string, { higherTimeframe: string; bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL'; expiresAt: number }>();
let brainMacroCache: { snap: any; expiresAt: number } | null = null;
const brainWatchlistPriceCache = new Map<string, { price: number; expiresAt: number }>();

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>(resolve => setTimeout(() => resolve(fallback), ms))
  ]);
}

async function resolveBrainMtfContext(symbol: string, timeframe: string): Promise<{ higherTimeframe: string; bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' } | null> {
  const htfMap: Record<string, string> = { '1m': '15m', '3m': '15m', '5m': '1h', '15m': '1h', '30m': '4h', '1h': '4h', '4h': '1d', '1d': '1w' };
  const htf = htfMap[timeframe] || '1h';
  const key = `${symbol}:${htf}`;
  const cached = brainMtfCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return { higherTimeframe: cached.higherTimeframe, bias: cached.bias };
  }
  const htfCandles = await withTimeout(exchange.fetchCandles(symbol, htf, 80), 900, [] as Candle[]);
  if (htfCandles.length < 25) return cached ? { higherTimeframe: cached.higherTimeframe, bias: cached.bias } : null;
  const first = htfCandles[0].close;
  const last = htfCandles[htfCandles.length - 1].close;
  const ema20 = htfCandles.slice(-20).reduce((s, c) => s + c.close, 0) / 20;
  const bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    last > ema20 * 1.001 && last > first ? 'BULLISH' : last < ema20 * 0.999 && last < first ? 'BEARISH' : 'NEUTRAL';
  brainMtfCache.set(key, { higherTimeframe: htf, bias, expiresAt: Date.now() + 30_000 });
  return { higherTimeframe: htf, bias };
}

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
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Pragma': 'no-cache',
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
  return {
    fastEmaPeriod: Math.max(2, Number(source.fastEmaPeriod || source.fastEma || DEFAULT_STRATEGY_SETTINGS.fastEmaPeriod)),
    slowEmaPeriod: Math.max(5, Number(source.slowEmaPeriod || source.slowEma || DEFAULT_STRATEGY_SETTINGS.slowEmaPeriod)),
    macroEmaPeriod: Math.max(20, Number(source.macroEmaPeriod || source.macroEma || DEFAULT_STRATEGY_SETTINGS.macroEmaPeriod)),
    liquidityLookback: Math.max(5, Number(source.liquidityLookback || source.lookback || DEFAULT_STRATEGY_SETTINGS.liquidityLookback)),
    minWickRatio: Math.min(0.9, Math.max(0.05, Number(source.minWickRatio || source.minWick || DEFAULT_STRATEGY_SETTINGS.minWickRatio))),
    riskPerTradePercent: Math.min(10, Math.max(0.25, Number(source.riskPerTradePercent || source.risk || DEFAULT_STRATEGY_SETTINGS.riskPerTradePercent))),
    riskRewardRatio: Math.max(1.0, Number(source.riskRewardRatio || source.rr || DEFAULT_STRATEGY_SETTINGS.riskRewardRatio)),
    useTrailingStop: source.useTrailingStop !== undefined ? String(source.useTrailingStop) !== 'false' && source.useTrailingStop !== false : DEFAULT_STRATEGY_SETTINGS.useTrailingStop,
    trailingStopAtrMult: Math.min(6, Math.max(0.5, Number(source.trailingStopAtrMult || source.trailMult || DEFAULT_STRATEGY_SETTINGS.trailingStopAtrMult))),
    tpPercent: Math.min(200, Math.max(0, Number(source.tpPercent || 0))),
    slPercent: Math.min(50, Math.max(0, Number(source.slPercent || 0))),
    rsiPeriod: Math.min(50, Math.max(4, Number(source.rsiPeriod || DEFAULT_STRATEGY_SETTINGS.rsiPeriod))),
    adxPeriod: Math.min(50, Math.max(5, Number(source.adxPeriod || DEFAULT_STRATEGY_SETTINGS.adxPeriod))),
    bbPeriod: Math.min(60, Math.max(5, Number(source.bbPeriod || DEFAULT_STRATEGY_SETTINGS.bbPeriod))),
    bbStdDev: Math.min(4, Math.max(1, Number(source.bbStdDev || DEFAULT_STRATEGY_SETTINGS.bbStdDev))),
    supertrendPeriod: Math.min(50, Math.max(5, Number(source.supertrendPeriod || DEFAULT_STRATEGY_SETTINGS.supertrendPeriod))),
    supertrendMultiplier: Math.min(6, Math.max(1, Number(source.supertrendMultiplier || DEFAULT_STRATEGY_SETTINGS.supertrendMultiplier))),
    initialBalance: Math.max(100, Number(source.initialBalance || DEFAULT_STRATEGY_SETTINGS.initialBalance)),
    feeBps: Math.min(200, Math.max(0, Number(source.feeBps ?? DEFAULT_STRATEGY_SETTINGS.feeBps))),
    slippageBps: Math.min(200, Math.max(0, Number(source.slippageBps ?? DEFAULT_STRATEGY_SETTINGS.slippageBps))),
    spreadBps: Math.min(100, Math.max(0, Number(source.spreadBps ?? DEFAULT_STRATEGY_SETTINGS.spreadBps))),
    maxDailyLossPercent: Math.min(20, Math.max(0.5, Number(source.maxDailyLossPercent ?? DEFAULT_STRATEGY_SETTINGS.maxDailyLossPercent))),
    maxDailyTrades: Math.min(5000, Math.max(1, Number(source.maxDailyTrades ?? DEFAULT_STRATEGY_SETTINGS.maxDailyTrades))),
    maxConsecutiveLosses: Math.min(15, Math.max(1, Number(source.maxConsecutiveLosses ?? DEFAULT_STRATEGY_SETTINGS.maxConsecutiveLosses))),
    dailyProfitTargetPercent: Math.min(50, Math.max(0, Number(source.dailyProfitTargetPercent ?? DEFAULT_STRATEGY_SETTINGS.dailyProfitTargetPercent))),
    maxOpenPositions: Math.min(15, Math.max(1, Number(source.maxOpenPositions ?? DEFAULT_STRATEGY_SETTINGS.maxOpenPositions))),
    lossCooldownMinutes: Math.min(1440, Math.max(0, Number(source.lossCooldownMinutes ?? DEFAULT_STRATEGY_SETTINGS.lossCooldownMinutes))),
    minRiskRewardRatio: Math.min(10, Math.max(1.0, Number(source.minRiskRewardRatio ?? DEFAULT_STRATEGY_SETTINGS.minRiskRewardRatio))),
    minSetupConfidence: Math.min(95, Math.max(25, Number(source.minSetupConfidence ?? DEFAULT_STRATEGY_SETTINGS.minSetupConfidence))),
    maxPortfolioHeatPercent: Math.min(20, Math.max(0.5, Number(source.maxPortfolioHeatPercent ?? DEFAULT_STRATEGY_SETTINGS.maxPortfolioHeatPercent))),
    partialTpEnabled: source.partialTpEnabled !== undefined ? String(source.partialTpEnabled) !== 'false' && source.partialTpEnabled !== false : DEFAULT_STRATEGY_SETTINGS.partialTpEnabled
  };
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

  const liveOrderFlow = orderFlowConnector.getCachedOrRefresh(symbol);
  let councilVotes = baseDiag?.councilVotes;
  if ((!councilVotes || councilVotes.length === 0) && candles.length >= 48) {
    try {
      const pState = paperTrader.getState();
      const councilRes = new MultiAgentTradingCouncil(settings).evaluate(candles, symbol, null, null, true, {
        equity: pState.cashBalance || settings.initialBalance || 10000,
        availableCash: pState.cashBalance || settings.initialBalance || 10000,
        openPositions: pState.positions || [],
        orderFlow: liveOrderFlow
      });
      councilVotes = councilRes.votes;
    } catch {
      councilVotes = undefined;
    }
  }

  const mergedDiagnostics = baseDiag
    ? {
        ...baseDiag,
        councilVotes,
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

  const tgInitData = req.headers['x-telegram-init-data'];
  if (typeof tgInitData === 'string' && tgInitData.trim().length > 0) {
    const botToken = telegramCommandCenter.getBotToken();
    const check = verifyTelegramWebAppInitData(tgInitData, botToken);
    if (!check.valid) {
      sendJson(res, 401, { error: `Telegram Mini App auth failed: ${check.reason}` });
      return true;
    }
    const authUser = telegramCommandCenter.security.isAuthorized({ userId: check.userId });
    if (!authUser.ok) {
      sendJson(res, 403, { error: `Unauthorized Telegram user: ${authUser.reason}` });
      return true;
    }
  }

  try {
    if (url.pathname === '/api/instruments' && req.method === 'GET') {
      sendJson(res, 200, { instruments: listCanonicalInstruments() });
      return true;
    }

    if (url.pathname === '/api/data/parity-check' && req.method === 'GET') {
      const rawSymbol = url.searchParams.get('symbol') || 'BTC/USDT';
      const timeframe = url.searchParams.get('timeframe') || '1h';
      const inst = resolveInstrument(rawSymbol);
      if (!inst) {
        sendJson(res, 400, { ok: false, error: `Invalid symbol: ${rawSymbol}` });
        return true;
      }
      const t0 = Date.now();
      const candles = await exchange.fetchCandles(inst.displaySymbol, timeframe, 120).catch(() => []);
      const latencyMs = Date.now() - t0;
      if (candles.length > 0) {
        sharedCandleSync.recordFeedSample(inst.displaySymbol, latencyMs, Date.now());
      }
      const report = sharedCandleSync.buildParityReport({
        symbol: inst.displaySymbol,
        timeframe,
        candles,
        fetchLatencyMs: latencyMs
      });
      sendJson(res, 200, report);
      return true;
    }

    if (url.pathname === '/api/brain/vortex-state' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol') || paperTrader.getState().symbol || 'BTC/USDT';
      const timeframe = url.searchParams.get('timeframe') || paperTrader.getState().timeframe || '1h';
      const t0 = performance.now();
      const [candles, orderFlow] = await Promise.all([
        exchange.fetchCandles(symbol, timeframe, 260).catch(() => []),
        orderFlowConnector.fetchSnapshot(symbol).catch(() => null)
      ]);
      const workerState = paperTrader.getState();
      const analytics = candles.length >= 20
        ? computeMarketAnalytics(candles, symbol, timeframe, workerState.strategyId, workerState.settings)
        : null;
      const snap = sharedVortexTelemetry.buildSnapshot({
        symbol,
        timeframe,
        candles,
        signal: analytics?.signal ?? null,
        diagnostics: analytics?.diagnostics ?? null,
        metrics: analytics?.metrics ?? null,
        riskState: paperTrader.getRiskSnapshot(),
        orderFlow,
        latencyMs: performance.now() - t0
      });
      sendJson(res, 200, snap);
      return true;
    }

    if (url.pathname === '/api/brain/history' && req.method === 'GET') {
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') || 50)));
      sendJson(res, 200, { cycles: sharedBrainTelemetry.getHistory(limit) });
      return true;
    }

    if (url.pathname === '/api/brain/simulate' && req.method === 'POST') {
      const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, any>;
      const sym = String(body.symbol || 'BTC/USDT');
      const cid = sharedBrainTelemetry.nextCycleId(sym);
      const emit = (sourceNode: any, targetNode: any, signalType: any, weight: number, confidence: number, reason: string) =>
        sharedBrainTelemetry.emitPulse({ cycleId: cid, sourceNode, targetNode, signalType, weight, confidence, latencyMs: 1.4, symbol: sym, reason });
      emit('FEED_EXCHANGE', 'AGENT_TREND', 'DATA_INGEST', 0.9, 100, `TEST SIM: ${sym} tick ingested`);
      emit('FEED_ORDERFLOW', 'AGENT_LIQUIDITY', 'DATA_INGEST', 0.85, 100, 'TEST SIM: CVD +2.4M delta shift');
      emit('AGENT_TREND', 'COUNCIL_DEBATE', 'AGENT_VOTE', 0.85, 82, 'TEST SIM: EMA 9/20 bullish alignment');
      emit('AGENT_LIQUIDITY', 'COUNCIL_DEBATE', 'AGENT_VOTE', 0.9, 88, 'TEST SIM: SSL sweep reclaimed');
      emit('AGENT_ICT', 'COUNCIL_DEBATE', 'AGENT_VOTE', 0.75, 79, 'TEST SIM: Bullish FVG retest');
      emit('COUNCIL_DEBATE', 'RISK_SHIELD', 'CONSENSUS_LONG', 0.92, 84, 'TEST SIM: 84% Bullish Consensus');
      const vetoed = Boolean(body.veto);
      if (vetoed) {
        emit('RISK_SHIELD', 'EXECUTION_CORE', 'RISK_VETO', 1, 100, 'TEST SIM: BLOCKED R:R 1.85 < 2.20');
      } else {
        emit('RISK_SHIELD', 'EXECUTION_CORE', 'ORDER_FIRED', 1, 84, `TEST SIM: LONG ${sym} approved`);
      }
      const cycle = sharedBrainTelemetry.completeCycle({
        cycleId: cid,
        symbol: sym,
        regime: 'TRENDING_BULL',
        outcome: vetoed ? 'VETOED' : 'APPROVED',
        bullForce: 84,
        bearForce: 16,
        totalLatencyMs: 3.2,
        vetoReason: vetoed ? 'TEST SIM: R:R < 2.20' : null
      });
      sendJson(res, 200, { ok: true, cycle });
      return true;
    }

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

    if (url.pathname === '/api/system/performance' && req.method === 'GET') {
      sendJson(res, 200, globalPerfMonitor.getReport());
      return true;
    }

    if (url.pathname === '/api/orderflow/status' && req.method === 'GET') {
      sendJson(res, 200, {
        ...(await getOrderflowStatus()),
        mcp: sharedOrderFlowMcpBridge.getStatus()
      });
      return true;
    }

    if (url.pathname === '/api/orderflow/snapshot' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol') || paperTrader.getState().symbol || 'BTC/USDT';
      const snap = await orderFlowConnector.fetchSnapshot(symbol);
      sendJson(res, 200, { ok: Boolean(snap), symbol, snapshot: snap });
      return true;
    }

    if (url.pathname === '/api/orderflow/terminal' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol') || paperTrader.getState().symbol || 'BTC/USDT';
      const timeframe = url.searchParams.get('timeframe') || '15m';
      const limit = Math.min(200, Math.max(48, Number(url.searchParams.get('limit') || 96)));
      const terminal = await orderFlowConnector.fetchTerminalAnalysis(symbol, timeframe, limit);
      sendJson(res, terminal ? 200 : 404, {
        ok: Boolean(terminal),
        symbol,
        timeframe,
        terminal,
        error: terminal ? null : `Unable to load Order Flow terminal data for ${symbol}`
      });
      return true;
    }

    if (url.pathname === '/api/orderflow/symbols' && req.method === 'GET') {
      const globalAssets = [
        { symbol: 'XAU/USD', name: 'Gold Spot/Perp', group: 'COMMODITIES' },
        { symbol: 'BTC/USDT', name: 'Bitcoin', group: 'CRYPTO' },
        { symbol: 'ETH/USDT', name: 'Ethereum', group: 'CRYPTO' },
        { symbol: 'SOL/USDT', name: 'Solana', group: 'CRYPTO' },
        { symbol: 'BNB/USDT', name: 'BNB', group: 'CRYPTO' },
        { symbol: 'XRP/USDT', name: 'XRP', group: 'CRYPTO' },
        { symbol: 'DOGE/USDT', name: 'Dogecoin', group: 'CRYPTO' },
        { symbol: 'AVAX/USDT', name: 'Avalanche', group: 'CRYPTO' },
        { symbol: 'ADA/USDT', name: 'Cardano', group: 'CRYPTO' },
        { symbol: 'LINK/USDT', name: 'Chainlink', group: 'CRYPTO' },
        { symbol: 'SUI/USDT', name: 'Sui', group: 'CRYPTO' },
        { symbol: 'NEAR/USDT', name: 'NEAR Protocol', group: 'CRYPTO' }
      ];
      sendJson(res, 200, {
        ok: true,
        global: globalAssets,
        india: INDIAN_INDEX_CATALOG
      });
      return true;
    }

    if (url.pathname === '/api/orderflow/screener' && req.method === 'GET') {
      const marketFilter = (url.searchParams.get('market') || 'all').toLowerCase();
      const globalList = paperTrader.getState().watchlist?.filter(s => !isIndianMarketSymbol(s))
        || ['XAU/USD', 'BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'BNB/USDT', 'XRP/USDT'];
      const indiaKeySet = INDIAN_INDEX_CATALOG
        .filter(i => i.isCore || ['NIFTYIT', 'NIFTYAUTO', 'NIFTYPHARMA', 'NIFTYMETAL', 'NIFTYPSUBANK', 'BANKEX'].includes(i.symbol))
        .map(i => i.symbol);
      const indiaFull = INDIAN_INDEX_CATALOG.map(i => i.symbol);
      const watchlist = marketFilter === 'india'
        ? (url.searchParams.get('scope') === 'full' ? indiaFull : indiaKeySet)
        : marketFilter === 'global'
          ? globalList
          : [...globalList, ...indiaKeySet];
      const snapshots = await orderFlowConnector.fetchScreenerBatch(watchlist);
      sendJson(res, 200, { ok: true, market: marketFilter, count: snapshots.length, snapshots });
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

    if (url.pathname === '/api/strategies/finrl-weights' && req.method === 'GET') {
      const state = paperTrader.getState();
      const symbol = url.searchParams.get('symbol') || state.symbol || 'BTC/USDT';
      const timeframe = url.searchParams.get('timeframe') || state.timeframe || '15m';
      const settings = parseSettings(Object.fromEntries(url.searchParams.entries()));
      const candles = await exchange.fetchCandles(symbol, timeframe, 220);
      sendJson(res, 200, { symbol, timeframe, ...computeFinrlEnsembleWeights(candles, settings) });
      return true;
    }

    if (url.pathname === '/api/ml/horizon-forecast' && req.method === 'GET') {
      const state = paperTrader.getState();
      const symbol = url.searchParams.get('symbol') || state.symbol || 'BTC/USDT';
      const timeframe = url.searchParams.get('timeframe') || state.timeframe || '15m';
      const candles = await exchange.fetchCandles(symbol, timeframe, 120);
      sendJson(res, 200, { symbol, timeframe, ...forecastPriceHorizons(candles) });
      return true;
    }

    if (url.pathname === '/api/ai-lens' && req.method === 'GET') {
      const state = paperTrader.getState();
      const symbol = url.searchParams.get('symbol') || state.symbol || 'BTC/USDT';
      const timeframe = url.searchParams.get('timeframe') || state.timeframe || '15m';
      const settings = parseSettings(Object.fromEntries(url.searchParams.entries()));
      const candles = await exchange.fetchCandles(symbol, timeframe, 260);
      const closed = candles.length > 2 ? candles.slice(0, -1) : candles;
      const analytics = computeMarketAnalytics(closed, symbol, timeframe, state.strategyId, settings);
      const finrl = computeFinrlEnsembleWeights(closed, settings);
      const forecast = forecastPriceHorizons(closed);
      sendJson(res, 200, {
        symbol,
        timeframe,
        closedBarTimestamp: closed[closed.length - 1]?.timestamp || null,
        regime: analytics.metrics.regime,
        metrics: analytics.metrics,
        signal: analytics.signal,
        finrlEnsemble: { signal: finrl.ensembleSignal, buyWeight: finrl.buyWeight, sellWeight: finrl.sellWeight },
        horizonForecast: forecast,
        riskState: paperTrader.getRiskSnapshot()
      });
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

    if ((url.pathname === '/api/agents/mtf-autonomous' || url.pathname === '/api/agents/mtf-autonomous/reevaluate') && (req.method === 'GET' || req.method === 'POST')) {
      const state = paperTrader.getState();
      const body = (req.method === 'POST' ? await readJsonBody(req).catch(() => ({})) : {}) as Record<string, any>;
      const symbol = url.searchParams.get('symbol') || body.symbol || state.symbol || 'BTC/USDT';
      const forceReeval = url.pathname.endsWith('/reevaluate') || url.searchParams.get('force') === 'true' || Boolean(body.forceReeval);

      const entries = await Promise.all(
        ALL_MTF_TIMEFRAMES.map(async (tf) => {
          const candles = await exchange.fetchCandles(symbol, tf, 200).catch(() => []);
          return [tf, candles] as [MtfTimeframe, typeof candles];
        })
      );
      const candlesByTimeframe = Object.fromEntries(entries) as Partial<Record<MtfTimeframe, any[]>>;
      const riskSnap = paperTrader.getRiskSnapshot();
      const report = autonomousMtfCoordinator.evaluate({
        symbol,
        candlesByTimeframe,
        baseSettings: state.settings,
        openPositions: state.positions || [],
        dailyPnlPercent: riskSnap.dailyPnlPercent || 0,
        forceReeval
      });
      sendJson(res, 200, { ok: true, report });
      return true;
    }

    if (url.pathname === '/api/agents/mtf-autonomous/config' && req.method === 'POST') {
      const body = await readJsonBody(req).catch(() => ({}));
      const updated = autonomousMtfCoordinator.updateRiskConfig(body || {});
      sendJson(res, 200, { ok: true, riskConfig: updated });
      return true;
    }

    if (url.pathname === '/api/skills' && req.method === 'GET') {
      const reload = url.searchParams.get('reload') === 'true';
      if (reload) AgentSkillRegistry.loadSkills(undefined, true);
      const skills = AgentSkillRegistry.getAllSkills().map(s => ({
        name: s.name,
        category: s.category,
        description: s.description,
        author: s.author,
        version: s.version,
        license: s.license,
        keyRules: s.keyRules,
        references: s.references
      }));
      sendJson(res, 200, {
        ok: true,
        totalSkills: skills.length,
        skills,
        agentBindings: AgentSkillRegistry.getAgentSkillMatrix()
      });
      return true;
    }

    if (url.pathname === '/api/trade/entry-plan' && (req.method === 'GET' || req.method === 'POST')) {
      const state = paperTrader.getState();
      const body = (req.method === 'POST' ? await readJsonBody(req).catch(() => ({})) : {}) as Record<string, any>;
      const symbol = String(url.searchParams.get('symbol') || body.symbol || state.symbol || 'XAU/USD');
      const timeframe = String(url.searchParams.get('timeframe') || body.timeframe || state.timeframe || '15m');
      const rawSide = String(url.searchParams.get('side') || body.side || 'BUY').toUpperCase();
      const side: 'BUY' | 'SELL' = rawSide === 'SELL' ? 'SELL' : 'BUY';
      const candles = await exchange.fetchCandles(symbol, timeframe, 120).catch(() => []);
      const riskSnap = paperTrader.getRiskSnapshot();
      const equity = Number(body.accountEquity ?? url.searchParams.get('equity') ?? state.equity ?? 10000);
      const riskPercent = Number(body.riskPercent ?? url.searchParams.get('riskPercent') ?? 0.5);
      const plan = TradeEntryToolkit.evaluate({
        symbol,
        side,
        candles,
        accountEquity: Number.isFinite(equity) && equity > 0 ? equity : 10000,
        riskPercent: Number.isFinite(riskPercent) && riskPercent > 0 ? riskPercent : 0.5,
        dailyPnlPercent: riskSnap.dailyPnlPercent || 0,
        maxDailyLossPercent: state.settings?.maxDailyLossPercent ?? 2.0,
        consecutiveLosses: riskSnap.consecutiveLosses || 0,
        maxConsecutiveLosses: state.settings?.maxConsecutiveLosses ?? 3,
        openPositions: state.positions || [],
        maxOpenPositions: state.maxConcurrentPositions || state.settings?.maxOpenPositions || 6,
        minRiskReward: state.settings?.minRiskRewardRatio ?? 2.0,
        customEntryPrice: body.entryPrice ? Number(body.entryPrice) : undefined,
        customStopLoss: body.stopLoss ? Number(body.stopLoss) : undefined,
        customTakeProfit: body.takeProfit ? Number(body.takeProfit) : undefined
      });
      sendJson(res, 200, { ok: true, plan });
      return true;
    }

    if (url.pathname === '/api/indication' && req.method === 'GET') {
      const state = paperTrader.getState();
      const symbol = String(url.searchParams.get('symbol') || state.symbol || 'XAU/USD');
      const timeframe = String(url.searchParams.get('timeframe') || state.timeframe || '1h');
      const riskPercent = Number(url.searchParams.get('riskPercent') ?? 0.5);
      const htfMap: Record<string, string> = { '1m': '15m', '5m': '15m', '15m': '1h', '1h': '4h', '4h': '1d', '1d': '1d' };
      const htf = htfMap[timeframe] || '4h';
      const [candles, htfCandles, newsSnapshot] = await Promise.all([
        exchange.fetchCandles(symbol, timeframe, 160).catch(() => []),
        htf !== timeframe ? exchange.fetchCandles(symbol, htf, 100).catch(() => []) : Promise.resolve([]),
        economicNewsEngine.getMacroSnapshot().catch(() => null)
      ]);
      let mtf: { higherTimeframe: string; bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' } | null = null;
      if (htfCandles.length >= 50) {
        const htfEma20 = TechnicalIndicators.getEMA(htfCandles, 20);
        const htfEma50 = TechnicalIndicators.getEMA(htfCandles, 50);
        const lastHtf = htfCandles[htfCandles.length - 1];
        const e20 = htfEma20[htfEma20.length - 1];
        const e50 = htfEma50[htfEma50.length - 1];
        const bias = lastHtf.close > e20 && e20 > e50 ? 'BULLISH' : lastHtf.close < e20 && e20 < e50 ? 'BEARISH' : 'NEUTRAL';
        mtf = { higherTimeframe: htf, bias };
      }
      const riskSnap = paperTrader.getRiskSnapshot();
      const indication = TradeIndicationEngine.build({
        symbol,
        timeframe,
        candles,
        mtf,
        newsSnapshot,
        accountEquity: state.equity || 10000,
        riskPercent: Number.isFinite(riskPercent) && riskPercent > 0 ? riskPercent : 0.5,
        dailyPnlPercent: riskSnap.dailyPnlPercent || 0,
        consecutiveLosses: riskSnap.consecutiveLosses || 0,
        openPositions: state.positions || [],
        settings: state.settings
      });
      const shouldNotify = url.searchParams.get('notify') === 'true';
      const telegram = shouldNotify
        ? await telegramNotifier.notifyTradeIndication(indication, true)
        : undefined;
      sendJson(res, 200, { ok: true, indication, telegram });
      return true;
    }

    if (url.pathname === '/api/indication/telegram' && req.method === 'POST') {
      const state = paperTrader.getState();
      const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, any>;
      const symbol = String(body.symbol || url.searchParams.get('symbol') || state.symbol || 'XAU/USD');
      const timeframe = String(body.timeframe || url.searchParams.get('timeframe') || state.timeframe || '1h');
      const riskPercent = Number(body.riskPercent ?? url.searchParams.get('riskPercent') ?? 0.5);
      const htfMap: Record<string, string> = { '1m': '15m', '5m': '15m', '15m': '1h', '1h': '4h', '4h': '1d', '1d': '1d' };
      const htf = htfMap[timeframe] || '4h';
      const [candles, htfCandles, newsSnapshot] = await Promise.all([
        exchange.fetchCandles(symbol, timeframe, 160).catch(() => []),
        htf !== timeframe ? exchange.fetchCandles(symbol, htf, 100).catch(() => []) : Promise.resolve([]),
        economicNewsEngine.getMacroSnapshot().catch(() => null)
      ]);
      let mtf: { higherTimeframe: string; bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' } | null = null;
      if (htfCandles.length >= 50) {
        const htfEma20 = TechnicalIndicators.getEMA(htfCandles, 20);
        const htfEma50 = TechnicalIndicators.getEMA(htfCandles, 50);
        const lastHtf = htfCandles[htfCandles.length - 1];
        const e20 = htfEma20[htfEma20.length - 1];
        const e50 = htfEma50[htfEma50.length - 1];
        const bias = lastHtf.close > e20 && e20 > e50 ? 'BULLISH' : lastHtf.close < e20 && e20 < e50 ? 'BEARISH' : 'NEUTRAL';
        mtf = { higherTimeframe: htf, bias };
      }
      const riskSnap = paperTrader.getRiskSnapshot();
      const indication = TradeIndicationEngine.build({
        symbol,
        timeframe,
        candles,
        mtf,
        newsSnapshot,
        accountEquity: state.equity || 10000,
        riskPercent: Number.isFinite(riskPercent) && riskPercent > 0 ? riskPercent : 0.5,
        dailyPnlPercent: riskSnap.dailyPnlPercent || 0,
        consecutiveLosses: riskSnap.consecutiveLosses || 0,
        openPositions: state.positions || [],
        settings: state.settings
      });
      const telegram = await telegramNotifier.notifyTradeIndication(indication, true);
      sendJson(res, telegram.sent ? 200 : 400, { ok: telegram.sent, telegram, indication });
      return true;
    }

    if (url.pathname === '/api/market' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol') || 'XAU/USD';
      const timeframe = url.searchParams.get('timeframe') || '1h';
      const strategyId = (url.searchParams.get('strategy') || 'ema_vwap_liquidity') as StrategyId;
      const limit = Math.min(Number(url.searchParams.get('limit') || 2500), 5000);
      const settings = parseSettings(Object.fromEntries(url.searchParams.entries()));

      const tMarket0 = performance.now();
      const [candles, ticker] = await Promise.all([
        exchange.fetchCandles(symbol, timeframe, limit),
        exchange.fetchTicker(symbol).catch(() => null)
      ]);
      const calcMs = Number((performance.now() - tMarket0).toFixed(1));
      if (!Array.isArray(candles) || candles.length === 0) {
        sendJson(res, 503, { error: `Market candles unavailable for ${symbol} (${timeframe})`, symbol, timeframe, candles: [] });
        return true;
      }

      sharedCandleSync.recordFeedSample(symbol, calcMs, Date.now());
      const analytics = computeMarketAnalytics(candles, symbol, timeframe, strategyId, settings);
      const latestCandle = candles[candles.length - 1];

      sendJson(res, 200, {
        symbol,
        currency: isIndianMarketSymbol(symbol) ? 'INR' : 'USD',
        timeframe,
        strategyId,
        strategyName: analytics.strategyName,
        marketStatus: getMarketSessionStatus(symbol, Date.now()),
        calcMs,
        computedAt: Date.now(),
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
          last: ticker?.last ?? latestCandle.close,
          changePercent: ticker?.percentage ?? 0,
          high: ticker?.high ?? latestCandle.high,
          low: ticker?.low ?? latestCandle.low,
          volume: ticker?.baseVolume ?? 0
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
      const needsKlineRefresh = !entry || !entry.lastKlineAt || (Date.now() - entry.lastKlineAt > 3000);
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
      if (!entry.candles || entry.candles.length === 0) {
        sendJson(res, 503, { error: `No candle data available for ${symbol}` });
        return true;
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
      const priceMovedEnough = !entry.lastAnalyticsPrice || Math.abs(livePrice - entry.lastAnalyticsPrice) / entry.lastAnalyticsPrice >= 0.002;
      const analyticsExpired = !entry.lastAnalytics || !entry.lastAnalyticsAt || (Date.now() - entry.lastAnalyticsAt > 5000);
      const analyticsUpdated = Boolean(needsKlineRefresh || priceMovedEnough || analyticsExpired);
      const analytics = analyticsUpdated
        ? globalPerfMonitor.measureSync('calculation', `LiveTickAnalytics(${symbol})`, () =>
            computeMarketAnalytics(entry.candles, symbol, timeframe, strategyId, settings)
          )
        : entry.lastAnalytics!;
      if (analyticsUpdated) {
        entry.lastAnalytics = analytics;
        entry.lastAnalyticsAt = Date.now();
        entry.lastAnalyticsPrice = livePrice;
      }

      paperTrader.updateMarkPriceIncremental(symbol, livePrice);
      const changePercent = entry.open24h > 0 ? ((livePrice - entry.open24h) / entry.open24h) * 100 : 0;

      const workerState = paperTrader.getState();
      const liveStats = await computeLivePortfolioStats(workerState, symbol, livePrice);
      const calcMs = Number((performance.now() - tTick0).toFixed(1));
      globalPerfMonitor.record('httpApi', calcMs, `GET /api/live-tick (${symbol})`);

      sendJson(res, 200, {
        symbol,
        timeframe,
        timestamp: Date.now(),
        computedAt: entry.lastAnalyticsAt ?? Date.now(),
        calcMs,
        analyticsUpdated,
        candle: liveCandle,
        ticker: {
          last: livePrice,
          changePercent: Number(changePercent.toFixed(3)),
          high: liveCandle.high,
          low: liveCandle.low,
          volume: liveCandle.volume
        },
        tail: analyticsUpdated ? {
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
        } : null,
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
      let timer: NodeJS.Timeout | null = null;
      const onBrainPulse = (pulse: any) => {
        if (!closed) {
          try { res.write(`event: brain_pulse\ndata: ${JSON.stringify(pulse)}\n\n`); } catch {}
        }
      };
      const onVortexPulse = (pulse: any) => {
        if (!closed) {
          try { res.write(`event: vortex_pulse\ndata: ${JSON.stringify(pulse)}\n\n`); } catch {}
        }
      };
      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
        sharedBrainTelemetry.off('brain_pulse', onBrainPulse);
        sharedVortexTelemetry.off('vortex_pulse', onVortexPulse);
      };
      sharedBrainTelemetry.on('brain_pulse', onBrainPulse);
      sharedVortexTelemetry.on('vortex_pulse', onVortexPulse);
      req.on('close', cleanup);

      let cachedCandles: Candle[] = [];
      let cachedAnalytics: ReturnType<typeof computeMarketAnalytics> | null = null;
      try {
        cachedCandles = await exchange.fetchCandles(symbol, timeframe, 260);
        if (closed) return true;
        if (cachedCandles.length > 0) {
          cachedAnalytics = computeMarketAnalytics(cachedCandles, symbol, timeframe, strategyId, settings);
        }
      } catch {
        if (closed) return true;
      }
      if (closed) return true;

      let isBusy = false;
      let tickCount = 0;

      const pushTick = async () => {
        if (closed || isBusy) return;
        isBusy = true;
        try {
          const prevLen = cachedCandles.length;
          const recentCandles = (await exchange.fetchFastKlines(symbol, timeframe, 5))
            || (await exchange.fetchCandles(symbol, timeframe, 5));
          cachedCandles = mergeLatestCandles(cachedCandles, recentCandles);
          if (!cachedCandles || cachedCandles.length === 0) return;
          const barRolled = cachedCandles.length !== prevLen;

          if (!cachedAnalytics || tickCount % 6 === 0 || barRolled) {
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
            tail: (tickCount % 6 === 1 || barRolled) && cachedAnalytics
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
            metrics: cachedAnalytics?.metrics ?? null,
            signal: cachedAnalytics?.signal ?? null,
            diagnostics: cachedAnalytics?.diagnostics ?? null,
            workerLive: {
              running: workerState.running,
              paused: Boolean(workerState.paused),
              symbol: workerState.symbol,
              strategyId: workerState.strategyId,
              equity: liveStats.liveEquity,
              cashBalance: workerState.cashBalance,
              realizedPnl: workerState.realizedPnl,
              winRate: workerState.winRate,
              unrealizedPnl: liveStats.liveUnrealized,
              unrealizedPnlPercent: liveStats.liveUnrealizedPct,
              markPrice: liveStats.markPrice,
              position: workerState.position,
              positions: liveStats.positions,
              maxConcurrentPositions: workerState.maxConcurrentPositions,
              priceBySymbol: liveStats.priceBySymbol,
              circuitBreakerTriggered: workerState.circuitBreakerTriggered,
              riskState: workerState.riskState,
              riskConfig: workerState.riskConfig,
              pendingProposals: workerState.pendingProposals,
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
      timer = setInterval(() => {
        void pushTick();
      }, 1500);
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
      const indiaPairs = marketFilter === 'india' || url.searchParams.get('scope') === 'full'
        ? INDIAN_INDEX_CATALOG.map(i => i.symbol)
        : INDIAN_INDEX_CATALOG
            .filter(i => i.isCore || ['NIFTYIT', 'NIFTYAUTO', 'NIFTYPHARMA', 'NIFTYMETAL', 'NIFTYPSUBANK', 'BANKEX'].includes(i.symbol))
            .map(i => i.symbol);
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

    if (url.pathname === '/api/news/macro-intel' && req.method === 'GET') {
      const refresh = url.searchParams.get('refresh') === 'true';
      const state = paperTrader.getState();
      const report = refresh
        ? await paperTrader.getMacroIntelBridge().fetchReport({
            trackedAssets: state.watchlist,
            currentPrices: state.priceBySymbol,
            forceRefresh: true
          })
        : (paperTrader.getMacroIntelBridge().getCachedReport() ||
            (await sharedMacroIntelBridge.fetchReport({
              trackedAssets: state.watchlist,
              currentPrices: state.priceBySymbol,
              forceRefresh: false
            })));
      sendJson(res, 200, {
        shadowMode: paperTrader.getMacroIntelBridge().isShadowMode(),
        report
      });
      return true;
    }

    if (url.pathname === '/api/news/macro-intel' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const state = paperTrader.getState();
      const report = await paperTrader.getMacroIntelBridge().fetchReport({
        trackedAssets: Array.isArray(body.trackedAssets) ? body.trackedAssets : state.watchlist,
        technicalSignals: Array.isArray(body.technicalSignals) ? body.technicalSignals : undefined,
        currentPrices: body.currentPrices || state.priceBySymbol,
        injectedArticles: Array.isArray(body.injectedArticles) ? body.injectedArticles : undefined,
        injectedCalendar: Array.isArray(body.injectedCalendar) ? body.injectedCalendar : undefined,
        forceRefresh: body.forceRefresh !== false,
        disableLlm: Boolean(body.disableLlm),
        includeLiveFeeds: body.includeLiveFeeds !== false,
        shadowMode: typeof body.shadowMode === 'boolean' ? body.shadowMode : undefined,
        simulateFailure: Boolean(body.simulateFailure)
      });
      sendJson(res, 200, {
        shadowMode: paperTrader.getMacroIntelBridge().isShadowMode(),
        report
      });
      return true;
    }

    if (url.pathname === '/api/news/macro-intel/replay' && (req.method === 'GET' || req.method === 'POST')) {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const scenario = url.searchParams.get('scenario') || body.scenario || undefined;
      const replayRes = await runPythonQuantBridge('macro_news_replay', { scenario }, 35000);
      sendJson(res, replayRes.ok ? 200 : 500, replayRes);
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
      const cat = url.searchParams.get('category') as any;
      const report = await fetchAllIndianIndices(cat || undefined);
      // Preserve backward-compatible `indices` array shape while returning full catalog
      const indices = report.indices.map(i => ({
        ...i,
        symbol: i.id,
        displayName: i.name,
        price: i.value,
        changePercent: i.changePercent ?? 0,
        high: i.dayHigh,
        low: i.dayLow,
        currency: 'INR'
      }));
      sendJson(res, 200, { ...report, indices });
      return true;
    }

    if (url.pathname === '/api/india/overview' && req.method === 'GET') {
      sendJson(res, 200, await buildIndianMarketOverview());
      return true;
    }

    if (url.pathname === '/api/india/nifty50' && req.method === 'GET') {
      sendJson(res, 200, await buildNifty50Explorer());
      return true;
    }

    if (url.pathname === '/api/india/contributions' && req.method === 'GET') {
      const idx = (url.searchParams.get('index') || 'NIFTY50').toUpperCase() as 'NIFTY50' | 'SENSEX' | 'BANKNIFTY' | 'FINNIFTY';
      sendJson(res, 200, await calculateIndexContribution(idx));
      return true;
    }

    if (url.pathname === '/api/india/sectors' && req.method === 'GET') {
      sendJson(res, 200, await analyzeSectorRotation());
      return true;
    }

    if (url.pathname === '/api/india/banking' && req.method === 'GET') {
      sendJson(res, 200, await analyzeBankingIntelligence());
      return true;
    }

    if (url.pathname === '/api/india/breadth' && req.method === 'GET') {
      sendJson(res, 200, await analyzeMarketBreadth());
      return true;
    }

    if (url.pathname === '/api/india/institutional' && req.method === 'GET') {
      sendJson(res, 200, await fetchInstitutionalActivity());
      return true;
    }

    if (url.pathname === '/api/india/derivatives' && req.method === 'GET') {
      const sym = (url.searchParams.get('symbol') || 'NIFTY').toUpperCase() as 'NIFTY' | 'BANKNIFTY' | 'FINNIFTY' | 'SENSEX';
      const expiry = url.searchParams.get('expiry') || undefined;
      sendJson(res, 200, await analyzeDerivatives(sym, expiry));
      return true;
    }

    if (url.pathname === '/api/india/global' && req.method === 'GET') {
      sendJson(res, 200, await analyzeGlobalMarkets());
      return true;
    }

    if (url.pathname === '/api/india/economic' && req.method === 'GET') {
      sendJson(res, 200, await fetchIndianEconomicAndNews());
      return true;
    }

    if (url.pathname === '/api/india/technicals' && req.method === 'GET') {
      const sym = url.searchParams.get('symbol') || 'NIFTY50';
      const tf = url.searchParams.get('timeframe') || '1h';
      sendJson(res, 200, await analyzeIndianTechnicals(sym, tf));
      return true;
    }

    if (url.pathname === '/api/india/regime' && req.method === 'GET') {
      sendJson(res, 200, await detectIndianMarketRegime());
      return true;
    }

    if (url.pathname === '/api/india/ai/ask' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const question = String(body.question || 'Why is NIFTY moving today?');
      sendJson(res, 200, await askIndianMarketIntelligenceAgent(question));
      return true;
    }

    if (url.pathname === '/api/india/agent-context' && req.method === 'GET') {
      const force = url.searchParams.get('refresh') === 'true';
      sendJson(res, 200, await getAgentIndianIntelligenceContext(force));
      return true;
    }

    if (url.pathname === '/api/india/alerts' && req.method === 'GET') {
      sendJson(res, 200, {
        alerts: indiaStore.getRecentAlerts(60),
        thresholds: indianMonitor.getThresholds()
      });
      return true;
    }

    if (url.pathname === '/api/india/alerts/scan' && req.method === 'POST') {
      const alerts = await indianMonitor.runScanCycle(true);
      sendJson(res, 200, { generated: alerts.length, alerts });
      return true;
    }

    if (url.pathname === '/api/india/alerts/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 200, { thresholds: indianMonitor.updateThresholds(body) });
      return true;
    }

    if (url.pathname === '/api/india/watchlist' && req.method === 'GET') {
      sendJson(res, 200, { symbols: indiaStore.getWatchlist() });
      return true;
    }

    if (url.pathname === '/api/india/watchlist' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const symbols = Array.isArray(body.symbols) ? body.symbols : [];
      sendJson(res, 200, { symbols: indiaStore.saveWatchlist(symbols) });
      return true;
    }

    if (url.pathname === '/api/india/audit' && req.method === 'GET') {
      sendJson(res, 200, { entries: indiaStore.getAuditLog(60) });
      return true;
    }

    if (url.pathname === '/api/india/nifty-intelligence' && req.method === 'GET') {
      const force = url.searchParams.get('refresh') === 'true';
      const persist = url.searchParams.get('persist') !== 'false';
      sendJson(res, 200, await niftyIntelligenceSynthesizer.synthesize(force, persist));
      return true;
    }

    if (url.pathname === '/api/india/nifty-intelligence/history' && req.method === 'GET') {
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 60)));
      const datePrefix = url.searchParams.get('date') || undefined;
      sendJson(res, 200, { snapshots: indiaStore.getNiftySnapshots(limit, datePrefix) });
      return true;
    }

    if (url.pathname === '/api/india/nifty-intelligence/confirm' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const assessment = await getNiftySignalConfirmation({
        signalType: String(body.signalType || 'GENERAL').toUpperCase() as any,
        direction: String(body.direction || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG',
        sector: body.sector ? String(body.sector) : undefined,
        independentlyConfirmed: Boolean(body.independentlyConfirmed)
      });
      sendJson(res, 200, assessment);
      return true;
    }

    if (url.pathname === '/api/india/nifty-intelligence/universe' && req.method === 'GET') {
      const asOf = url.searchParams.get('asOf');
      const constituents = asOf ? niftyUniverseManager.getUniverseAsOf(asOf) : niftyUniverseManager.getActiveUniverse();
      sendJson(res, 200, {
        asOf: asOf || 'LIVE',
        count: constituents.length,
        constituents,
        revisions: niftyUniverseManager.getRevisions()
      });
      return true;
    }

    if (url.pathname === '/api/india/nifty-intelligence/backtest' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const report = runNiftyIntelligenceResearchBacktest(body);
      sendJson(res, 200, report);
      return true;
    }

    if (url.pathname === '/api/intelligence/center' && req.method === 'GET') {
      const refresh = url.searchParams.get('refresh') === 'true';
      const symbol = url.searchParams.get('symbol') || 'NIFTY50';
      const timeframe = url.searchParams.get('timeframe') || '1h';
      const intel = await buildMarketIntelligenceCenterSnapshot(refresh);
      const discoverySymbols = [symbol, 'NIFTY50', 'BANKNIFTY', 'XAU/USD', 'BTC/USDT'].filter(
        (v, idx, arr) => arr.indexOf(v) === idx
      );
      const opportunities = await Promise.all(
        discoverySymbols.slice(0, 4).map(async sym => {
          try {
            const candles = await exchange.fetchCandles(sym, timeframe, 240);
            return TradeDiscoveryEngine.evaluateInstrument({ symbol: sym, timeframe, candles, intel });
          } catch {
            return TradeDiscoveryEngine.evaluateInstrument({ symbol: sym, timeframe, candles: [], intel });
          }
        })
      );
      sendJson(res, 200, {
        intel,
        opportunities,
        primaryAgentCouncil: opportunities[0]?.councilAssessment ?? null
      });
      return true;
    }

    if (url.pathname === '/api/intelligence/discover' && req.method === 'GET') {
      const timeframe = url.searchParams.get('timeframe') || '1h';
      const raw = url.searchParams.get('symbols');
      const symbols = raw
        ? raw.split(',').map(s => s.trim()).filter(Boolean)
        : ['NIFTY50', 'BANKNIFTY', 'XAU/USD', 'BTC/USDT', 'ETH/USDT', 'SOL/USDT'];
      const intel = await buildMarketIntelligenceCenterSnapshot(false);
      const opportunities = await Promise.all(
        symbols.map(async sym => {
          try {
            const candles = await exchange.fetchCandles(sym, timeframe, 240);
            return TradeDiscoveryEngine.evaluateInstrument({ symbol: sym, timeframe, candles, intel });
          } catch {
            return TradeDiscoveryEngine.evaluateInstrument({ symbol: sym, timeframe, candles: [], intel });
          }
        })
      );
      opportunities.sort((a, b) => b.compositeScore - a.compositeScore);
      sendJson(res, 200, { timeframe, generatedAt: Date.now(), opportunities });
      return true;
    }

    if (url.pathname === '/api/intelligence/memory' && req.method === 'GET') {
      sendJson(res, 200, {
        summary: sharedIntelligenceMemory.getSummary(),
        state: sharedIntelligenceMemory.queryAsOf(Date.now())
      });
      return true;
    }

    if (url.pathname === '/api/intelligence/ab-evaluate' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const symbol = parseTradingViewInput(String(body.symbol || 'BTC/USDT')).symbol;
      const timeframe = String(body.timeframe || '1h');
      const candles = await exchange.fetchCandles(symbol, timeframe, 500);
      const report = evaluateIntelligenceImpactAB({
        candles,
        symbol,
        timeframe,
        memory: sharedIntelligenceMemory
      });
      sendJson(res, 200, report);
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

    if (url.pathname === '/api/webhook/agent-lens' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const parsedLens = parseAgentLensWebhook(body);
      const parsedSymbol = parseTradingViewInput(parsedLens.symbol);
      const workerState = await paperTrader.executeTradingViewSignal({
        symbol: parsedSymbol.symbol,
        action: parsedLens.action,
        timeframe: parsedLens.timeframe || parsedSymbol.timeframe,
        source: parsedLens.source,
        stopLoss: parsedLens.stopLoss,
        takeProfit: parsedLens.takeProfit
      });
      sendJson(res, 200, {
        ok: true,
        lens: parsedLens,
        workerState
      });
      return true;
    }

    if (url.pathname === '/api/lens' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol') || 'XAU/USD';
      const timeframe = url.searchParams.get('timeframe') || '1h';
      const threshold = Number(url.searchParams.get('threshold') || 65);
      const candles = await exchange.fetchCandles(symbol, timeframe, 260);
      const packet = buildAgentLensPacket(candles, symbol, timeframe, threshold);
      sendJson(res, 200, packet);
      return true;
    }

    if (url.pathname === '/api/debate' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol') || 'XAU/USD';
      const timeframe = url.searchParams.get('timeframe') || '1h';
      const candles = await exchange.fetchCandles(symbol, timeframe, 260);
      const debate = runBullBearDebate(candles, symbol, timeframe);
      sendJson(res, 200, debate);
      return true;
    }

    if (url.pathname === '/api/quant/gate' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = await runPythonQuantBridge('robustness_gate', body, 25000);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }

    if (url.pathname === '/api/fundamentals/edgar' && req.method === 'GET') {
      const ticker = url.searchParams.get('ticker') || 'AAPL';
      const limit = Number(url.searchParams.get('limit') || 8);
      const result = await runPythonQuantBridge('edgar_filings', { ticker, limit }, 25000);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }

    if (url.pathname === '/api/hyperliquid/markets' && req.method === 'GET') {
      const limit = Number(url.searchParams.get('limit') || 25);
      const result = await runPythonQuantBridge('hyperliquid_markets', { limit }, 20000);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }

    if (url.pathname === '/api/repos/status' && req.method === 'GET') {
      const result = await runPythonQuantBridge('repo_status', {}, 15000);
      sendJson(res, result.ok ? 200 : 500, result);
      return true;
    }

    if (url.pathname === '/api/quant/backtest-py' && (req.method === 'GET' || req.method === 'POST')) {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const symbol = String(body.symbol || url.searchParams.get('symbol') || 'XAU/USD');
      const timeframe = String(body.timeframe || url.searchParams.get('timeframe') || '1h');
      const fast = Number(body.fast || url.searchParams.get('fast') || 9);
      const slow = Number(body.slow || url.searchParams.get('slow') || 21);
      const candles = Array.isArray(body.candles) ? body.candles : await exchange.fetchCandles(symbol, timeframe, 300).catch(() => []);
      const result = await runPythonQuantBridge('backtest_py', { symbol, fast, slow, candles }, 30000);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }

    if (url.pathname === '/api/quant/alphalens-ic' && (req.method === 'GET' || req.method === 'POST')) {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const symbol = String(body.symbol || url.searchParams.get('symbol') || 'XAU/USD');
      const timeframe = String(body.timeframe || url.searchParams.get('timeframe') || '1h');
      const horizon = Number(body.horizon || url.searchParams.get('horizon') || 5);
      const candles = Array.isArray(body.candles) ? body.candles : await exchange.fetchCandles(symbol, timeframe, 300).catch(() => []);
      const result = await runPythonQuantBridge('alphalens_ic', { symbol, horizon, candles }, 30000);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }

    if (url.pathname === '/api/backtest' && (req.method === 'GET' || req.method === 'POST')) {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const symbol = body.symbol || url.searchParams.get('symbol') || 'XAU/USD';
      const timeframe = body.timeframe || url.searchParams.get('timeframe') || '1h';
      const strategyId = (body.strategy || url.searchParams.get('strategy') || 'ema_vwap_liquidity') as StrategyId;
      const limit = Math.min(Number(body.limit || url.searchParams.get('limit') || 1500), 5000);
      const settings = parseSettings(body.settings ? { ...body, ...body.settings } : { ...Object.fromEntries(url.searchParams.entries()), ...body });

      const candles = await exchange.fetchCandles(symbol, timeframe, limit);
      const strategy = createStrategy(strategyId, settings);
      const engine = new BacktestEngine(
        strategy,
        settings.initialBalance,
        settings.riskPerTradePercent,
        settings.useTrailingStop,
        { feeBps: settings.feeBps, slippageBps: settings.slippageBps }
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
      const limit = Math.min(Number(body.limit || url.searchParams.get('limit') || 1500), 5000);
      const folds = Math.min(6, Math.max(2, Number(body.folds || url.searchParams.get('folds') || 4)));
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
      const limit = Math.min(Number(body.limit || url.searchParams.get('limit') || 350), 1000);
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

    if (url.pathname === '/api/analytics/loss-audit' && req.method === 'GET') {
      const state = paperTrader.getState();
      const symbolFilter = url.searchParams.get('symbol') || undefined;
      const strategyFilter = url.searchParams.get('strategy') || undefined;
      const timeframeFilter = url.searchParams.get('timeframe') || undefined;
      const audit = LossAnalyzer.audit(state.trades || [], {
        symbol: symbolFilter,
        strategyId: strategyFilter,
        timeframe: timeframeFilter
      });
      sendJson(res, 200, { audit });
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
      const limit = Math.min(200, Math.max(10, Number(url.searchParams.get('limit') || 50)));
      sendJson(res, 200, { orders: paperTrader.getOrders(limit) });
      return true;
    }

    if (url.pathname === '/api/worker/rejections' && req.method === 'GET') {
      const limit = Math.min(150, Math.max(10, Number(url.searchParams.get('limit') || 50)));
      sendJson(res, 200, { rejections: paperTrader.getRejectedSetups(limit) });
      return true;
    }

    if (url.pathname === '/api/backtest/walkforward' && (req.method === 'GET' || req.method === 'POST')) {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const symbol = body.symbol || url.searchParams.get('symbol') || 'XAU/USD';
      const timeframe = body.timeframe || url.searchParams.get('timeframe') || '1h';
      const strategyId = (body.strategy || url.searchParams.get('strategy') || 'ema_vwap_liquidity') as StrategyId;
      const limit = Math.min(Number(body.limit || url.searchParams.get('limit') || 1500), 5000);
      const folds = Math.min(6, Math.max(2, Number(body.folds || url.searchParams.get('folds') || 4)));
      const settings = parseSettings(body.settings ? { ...body, ...body.settings } : { ...Object.fromEntries(url.searchParams.entries()), ...body });

      const candles = await exchange.fetchCandles(symbol, timeframe, limit);
      const strategy = createStrategy(strategyId, settings);
      const engine = new BacktestEngine(
        strategy,
        settings.initialBalance,
        settings.riskPerTradePercent,
        settings.useTrailingStop,
        { feeBps: settings.feeBps, slippageBps: settings.slippageBps }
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
      const limit = Math.min(25, Math.max(5, Number(url.searchParams.get('limit') || 16)));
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

    if (url.pathname === '/api/telegram/status' && req.method === 'GET') {
      sendJson(res, 200, telegramCommandCenter.getStatus());
      return true;
    }

    if (url.pathname === '/api/telegram/audit' && req.method === 'GET') {
      const limit = Math.min(200, Math.max(5, Number(url.searchParams.get('limit') || 50)));
      sendJson(res, 200, { entries: telegramCommandCenter.security.readAuditLog(limit) });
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

      const existingInflight = brainInflightMap.get(cacheKey);
      if (existingInflight) {
        const data = await existingInflight;
        sendJson(res, 200, data);
        return true;
      }

      const buildBrainPromise = (async () => {
      const tStart = Date.now();
      const liveStats = await computeLivePortfolioStats(state);
      const cachedOf = orderFlowConnector.getCachedOrRefresh(targetSymbol);
      const macroPromise = brainMacroCache && brainMacroCache.expiresAt > Date.now()
        ? Promise.resolve(brainMacroCache.snap)
        : withTimeout(economicNewsEngine.getMacroSnapshot(), 550, brainMacroCache?.snap ?? null).then(snap => {
            if (snap) brainMacroCache = { snap, expiresAt: Date.now() + 60_000 };
            return snap;
          });

      const [rawCandles, fastMark, liveOfSnap, mtfCtx, macroSnap] = await Promise.all([
        exchange.fetchCandles(targetSymbol, targetTf, 260).catch(() => []),
        resolveFastMarkPrice(targetSymbol, 0).catch(() => 0),
        cachedOf
          ? Promise.resolve(cachedOf)
          : withTimeout(orderFlowConnector.fetchSnapshot(targetSymbol), 600, null),
        resolveBrainMtfContext(targetSymbol, targetTf),
        macroPromise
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
      const orderFlowSnap = liveOfSnap || (candles.length >= 5 ? orderFlowConnector.buildFromCandles(targetSymbol, candles) : null);
      const sbBridge = paperTrader.getSuperBrainBridge();
      if (candles.length >= 30) {
        sbBridge.scheduleRefresh(targetSymbol, targetTf, candles);
      }
      const superBrainSnap = sbBridge.getCachedDecision(targetSymbol, targetTf);
      const hyperliquidCoin = sbBridge.getCachedHyperliquidCoin(targetSymbol);
      const alphalensIc = sbBridge.getCachedAlphalens(targetSymbol, targetTf);
      const backtestPy = sbBridge.getCachedBacktestPy(targetSymbol, targetTf);
      const edgarFilings = sbBridge.getCachedEdgar(targetSymbol);

      const council = candles.length >= 48
        ? new MultiAgentTradingCouncil(state.settings).evaluate(candles, targetSymbol, mtfCtx, macroSnap, true, {
            equity: liveStats.liveEquity,
            availableCash: state.cashBalance,
            openPositions: liveStats.positions,
            orderFlow: orderFlowSnap,
            superBrain: superBrainSnap,
            hyperliquidCoin,
            alphalensIc,
            backtestPy,
            edgarFilings
          })
        : (state.lastCouncilDecision || null);

      const watchlistSyms = (state.watchlist || []).slice(0, 8);
      await Promise.all(
        watchlistSyms.map(async s => {
          if (!liveStats.priceBySymbol[s]) {
            const wc = brainWatchlistPriceCache.get(s);
            if (wc && wc.expiresAt > Date.now()) {
              liveStats.priceBySymbol[s] = wc.price;
            } else {
              const px = await withTimeout(resolveFastMarkPrice(s, 0), 450, wc?.price ?? 0);
              if (px > 0) brainWatchlistPriceCache.set(s, { price: px, expiresAt: Date.now() + 3000 });
              liveStats.priceBySymbol[s] = px;
            }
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
        macroIntelligence: paperTrader.getMacroIntelBridge().getCachedReport() || sharedMacroIntelBridge.getCachedReport(),
        council,
        orderFlow: orderFlowSnap,
        mcpOrderFlow: sharedOrderFlowMcpBridge.getStatus(),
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
          maxDrawdownPct: PerformanceAnalyticsEngine.analyze(trades, state.initialBalance || 10000).maxDrawdownPercent,
          orderFlow: orderFlowSnap
        }),
        decisionLogs: (state.logs || []).slice(0, 24)
      };

      brainPayloadCache.set(cacheKey, { data: brainData, expiresAt: Date.now() + 1200 });
      return brainData;
      })();

      brainInflightMap.set(cacheKey, buildBrainPromise);
      try {
        const brainData = await buildBrainPromise;
        sendJson(res, 200, brainData);
      } finally {
        brainInflightMap.delete(cacheKey);
      }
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
      if (process.env.ENABLE_REMOTE_SHELL !== 'true') {
        sendJson(res, 403, { ok: false, error: 'Remote shell is disabled. Set ENABLE_REMOTE_SHELL=true to enable.' });
        return true;
      }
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

    if (url.pathname === '/api/worker/position/close' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const symbol = String(body.symbol || 'PRIMARY');
      const ratio = body.ratio !== undefined ? Number(body.ratio) : 1.0;
      const reason = String(body.reason || 'Closed via Telegram Control');
      const result = paperTrader.closePositionInteractive(symbol, ratio, reason);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }

    if (url.pathname === '/api/worker/position/breakeven' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const symbol = String(body.symbol || 'PRIMARY');
      const result = paperTrader.moveStopToBreakeven(symbol);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }

    if (url.pathname === '/api/worker/position/trail' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const symbol = String(body.symbol || 'PRIMARY');
      const trailPct = body.trailPct !== undefined ? Number(body.trailPct) : 0.5;
      const result = paperTrader.trailStopLoss(symbol, trailPct);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }

    if (url.pathname === '/api/worker/close-all' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = paperTrader.closeAllPositions(String(body.reason || 'Close All via Telegram Control'));
      sendJson(res, 200, result);
      return true;
    }

    if (url.pathname === '/api/worker/kill-switch' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const reason = String(body.reason || 'Telegram Emergency Kill Switch');
      const closed = paperTrader.closeAllPositions(`Kill Switch: ${reason}`);
      const state = paperTrader.triggerEmergencyShutdown(reason);
      sendJson(res, 200, { ok: true, closedCount: closed.closedCount, state });
      return true;
    }

    if (url.pathname === '/api/worker/mode' && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (typeof body.shadowMode === 'boolean') {
        paperTrader.setShadowMode(body.shadowMode);
      }
      if (typeof body.approvalMode === 'boolean') {
        paperTrader.setApprovalMode(body.approvalMode);
      }
      sendJson(res, 200, paperTrader.getState());
      return true;
    }

    if (url.pathname === '/api/worker/pause-for' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const minutes = Number(body.minutes || 60);
      const reason = String(body.reason || `Paused for ${minutes}m via Telegram Control`);
      sendJson(res, 200, paperTrader.pauseForMinutes(minutes, reason));
      return true;
    }

    if (url.pathname === '/api/worker/instrument-toggle' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const symbol = String(body.symbol || '').trim();
      if (!symbol) {
        sendJson(res, 400, { error: 'symbol is required' });
        return true;
      }
      const enabled = typeof body.enabled === 'boolean' ? body.enabled : undefined;
      sendJson(res, 200, paperTrader.toggleInstrument(symbol, enabled));
      return true;
    }

    if (url.pathname === '/api/worker/hitl/pending' && req.method === 'GET') {
      sendJson(res, 200, { proposals: paperTrader.getPendingHitlProposals() });
      return true;
    }

    if (url.pathname === '/api/worker/hitl/resolve' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const proposalId = String(body.proposalId || '').trim();
      const decision = String(body.decision || 'SKIP').toUpperCase() as 'FULL' | 'HALF' | 'SKIP';
      if (!proposalId || !['FULL', 'HALF', 'SKIP'].includes(decision)) {
        sendJson(res, 400, { error: 'Valid proposalId and decision (FULL|HALF|SKIP) required' });
        return true;
      }
      const result = paperTrader.resolveHitlProposal(proposalId, decision);
      sendJson(res, result.ok || result.expired ? 200 : 400, result);
      return true;
    }

    if (url.pathname === '/api/analytics/expectancy-autopsy' && req.method === 'GET') {
      sendJson(res, 200, paperTrader.getExpectancyAutopsy());
      return true;
    }

    if (url.pathname === '/api/analytics/expectancy-reenable' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const key = String(body.key || '').trim();
      if (!key) {
        sendJson(res, 400, { error: 'key is required' });
        return true;
      }
      sendJson(res, 200, { ok: paperTrader.reEnableExpectancyBucket(key), key });
      return true;
    }

    if (url.pathname === '/api/worker/retest/cancel' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const orderId = String(body.orderId || '').trim();
      if (!orderId) {
        sendJson(res, 400, { error: 'orderId is required' });
        return true;
      }
      sendJson(res, 200, { ok: paperTrader.cancelArmedRetestOrder(orderId), orderId });
      return true;
    }

    if (url.pathname === '/api/ml/status' && req.method === 'GET') {
      const health = await sharedMlSupervisor.checkHealth();
      sendJson(res, 200, {
        ...health,
        lastDecision: paperTrader.getState().lastMlGateDecision || null
      });
      return true;
    }

    if (url.pathname === '/api/worker/broker' && req.method === 'GET') {
      sendJson(res, 200, await brokerRouter.getStatus());
      return true;
    }

    if (url.pathname === '/api/worker/chart-data' && req.method === 'GET') {
      const st = paperTrader.getState();
      const sym = String(url.searchParams.get('symbol') || st.symbol || 'XAU/USD').trim();
      const tf = String(url.searchParams.get('timeframe') || st.timeframe || '15m').trim();
      const candles = await exchange.fetchCandles(sym, tf, 120).catch(() => []);
      const analytics = candles.length >= 25
        ? computeMarketAnalytics(candles, sym, tf, st.strategyId, st.settings)
        : null;
      const openPos = (st.positions || []).find(p => p.symbol === sym) || null;
      sendJson(res, 200, {
        symbol: sym,
        timeframe: tf,
        candles: candles.slice(-70),
        regime: analytics?.metrics?.regime || st.lastMarketRegime?.regime || 'UNKNOWN',
        signal: analytics?.signal || null,
        diagnostics: analytics?.diagnostics || null,
        position: openPos
      });
      return true;
    }

    if (url.pathname === '/api/worker/chat' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const message = String(body.message || '').trim();
      const chatId = String(body.chatId || 'tg-ctrl');
      if (!message) {
        sendJson(res, 400, { error: 'message is required' });
        return true;
      }
      const ctx = buildTelegramCommandContext();
      const replyObj = await ctx.askChatAgent(message, chatId);
      sendJson(res, 200, replyObj);
      return true;
    }

    if (url.pathname === '/api/superbrain/evaluate' && (req.method === 'GET' || req.method === 'POST')) {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const st = paperTrader.getState();
      const sym = String(body.symbol || url.searchParams.get('symbol') || st.symbol || 'XAU/USD');
      const tf = String(body.timeframe || url.searchParams.get('timeframe') || st.timeframe || '1h');
      const offline = url.searchParams.get('offline') === 'true' || Boolean(body.offline);
      const candles = await exchange.fetchCandles(sym, tf, 220).catch(() => []);
      const riskSnap = paperTrader.getRiskSnapshot();
      const result = await runPythonQuantBridge('superbrain_eval', {
        dataDir: DATA_DIR,
        symbol: sym,
        timeframe: tf,
        candles,
        offline,
        disableLlm: body.disableLlm !== false,
        openPositionsCount: (st.positions || []).length,
        currentDailyLossPct: Math.max(0, -(riskSnap?.dailyPnlPercent || 0)),
        currentHeatPct: riskSnap?.portfolioHeatPercent || 0
      }, 35000);
      sendJson(res, result.ok ? 200 : 500, result);
      return true;
    }

    if (url.pathname === '/api/superbrain/validate' && (req.method === 'GET' || req.method === 'POST')) {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const sym = String(body.symbol || url.searchParams.get('symbol') || 'XAU/USD');
      const offline = url.searchParams.get('offline') !== 'false' && body.offline !== false;
      const result = await runPythonQuantBridge('superbrain_validate', { symbol: sym, offline }, 45000);
      sendJson(res, result.ok ? 200 : 500, result);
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
  let filePath = path.resolve(WEB_DIR, safePath.replace(/^[/\\]+/, ''));
  const rel = path.relative(WEB_DIR, filePath);
  if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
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
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const auth = authorizeDashboardRequest(req, reqUrl);
      if (!auth.allowed) {
        if (reqUrl.pathname === '/api/health' && req.method === 'GET') {
          sendJson(res, 200, { ok: true, timestamp: Date.now() });
          return;
        }
        if (reqUrl.pathname.startsWith('/api/')) {
          sendJson(res, 401, { error: 'Unauthorized: open dashboard from your authorized Telegram bot (/dashboard).' });
        } else {
          res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            '<!doctype html><html><body style="font-family:sans-serif;background:#0b0f17;color:#e2e8f0;padding:32px;text-align:center;">' +
            '<h2>🔒 AetherQuant Mobile Access Protected</h2>' +
            '<p>Open this dashboard directly from your authorized Telegram bot using <code>/dashboard</code> or <code>/panel</code>.</p>' +
            '</body></html>'
          );
        }
        return;
      }
      if (auth.setAuthCookieToken) {
        const isHttps = String(req.headers['x-forwarded-proto'] || '').includes('https');
        res.setHeader(
          'Set-Cookie',
          `aq_mobile_auth=${encodeURIComponent(auth.setAuthCookieToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200${isHttps ? '; Secure' : ''}`
        );
      }
      const handled = await handleApi(req, res, reqUrl);
      if (!handled) {
        serveStatic(res, reqUrl);
      }
    } catch (err: any) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err?.message || 'Internal server error' });
      } else {
        try { res.end(); } catch {}
      }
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
        sharedMlSupervisor.startIfEnabled();
        process.once('SIGINT', () => sharedMlSupervisor.stop());
        process.once('SIGTERM', () => sharedMlSupervisor.stop());
        void paperTrader.autoStartIfEnabled();
        telegramCommandCenter.setDeps(buildTelegramCommandCenterDeps());
        const tgController = String(process.env.TELEGRAM_CONTROL_CENTER || 'node').trim().toLowerCase();
        if (tgController === 'python') {
          console.log('ℹ️  Telegram getUpdates owned by Python telegram_ctrl (TELEGRAM_CONTROL_CENTER=python); skipping duplicate Node poller.');
        } else {
          void telegramCommandCenter.start().then(r => {
            if (!r.ok) telegramNotifier.startCommandPolling(buildTelegramCommandContext());
          });
        }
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
