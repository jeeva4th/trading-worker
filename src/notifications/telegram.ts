import fs from 'fs';
import path from 'path';
import { TradeIndication } from '../intelligence/tradeIndicationEngine';
import { PerformanceAnalyticsEngine, PerformanceReport } from '../analytics/performanceEngine';
import { RiskConfig } from '../engine/riskManager';
import { Position, RiskStateSnapshot, SetupDiagnostics, TelegramConfig, TradeRecord } from '../types';
import { TokenRiskReport } from '../dex';
import { writeJsonAtomic } from '../utils/logger';

export interface EntryAlertPayload {
  symbol: string;
  timeframe: string;
  price: number;
  stopLoss: number;
  takeProfit: number;
  reason: string;
  candleTimestamp?: number;
  diagnostics?: SetupDiagnostics | null;
}

export interface TelegramCommandContext {
  getState: () => {
    running: boolean;
    paused?: boolean;
    symbol: string;
    timeframe: string;
    strategyName: string;
    cashBalance: number;
    initialBalance: number;
    equity: number;
    realizedPnl: number;
    unrealizedPnl: number;
    winRate: number;
    lastPrice: number;
    positions: Position[];
    trades: TradeRecord[];
    circuitBreakerTriggered: boolean;
    riskState?: RiskStateSnapshot;
    riskConfig?: RiskConfig;
    lastMarketRegime?: { summary: string; regime: string; tradeable: boolean } | null;
    lastSignal?: { type: string; reason: string; price: number } | null;
  };
  startBot: () => Promise<unknown>;
  pauseBot: () => unknown;
  resumeBot: () => unknown;
  getAnalystSummary?: () => Promise<string>;
  askChatAgent?: (message: string, chatId: string) => Promise<{
    reply: string;
    symbol?: string;
    timeframe?: string;
    mode?: string;
  }>;
  clearChatHistory?: (chatId: string) => void;
  getPredictionsSummary?: (symbol?: string) => Promise<string>;
  getPreMarketSummary?: () => Promise<string>;
}

export function isInvalidBotUsernameChatId(chatId: string): boolean {
  const trimmed = String(chatId || '').trim();
  return /^@[a-z0-9_]+bot$/i.test(trimmed);
}

export function escapeTelegramHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function formatMarkdownForTelegramHtml(markdown: string): string {
  const src = String(markdown ?? '').trim();
  if (!src) return '';

  const codeBlocks: string[] = [];
  let text = src.replace(/```(?:\w+)?\n?([\s\S]*?)```/g, (_m, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre>${escapeTelegramHtml(String(code).trimEnd())}</pre>`);
    return `\u0000CODEBLOCK_${idx}\u0000`;
  });

  const inlineCodes: string[] = [];
  text = text.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code>${escapeTelegramHtml(code)}</code>`);
    return `\u0000INLINECODE_${idx}\u0000`;
  });

  text = escapeTelegramHtml(text);
  text = text.replace(/^#{1,4}\s+(.+)$/gm, '<b>$1</b>');
  text = text.replace(/^\s*[-*]\s+/gm, '• ');
  text = text.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  text = text.replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s).,!?:;]|$)/g, '$1<i>$2</i>');

  text = text.replace(/\u0000INLINECODE_(\d+)\u0000/g, (_m, i) => inlineCodes[Number(i)] || '');
  text = text.replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_m, i) => codeBlocks[Number(i)] || '');
  return text;
}

export function splitTelegramHtmlChunks(html: string, maxLen = 3900): string[] {
  const text = String(html ?? '').trim();
  if (!text) return [];
  if (text.length <= maxLen) return [text];

  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf('\n\n', maxLen);
    if (splitAt < maxLen * 0.4) splitAt = remaining.lastIndexOf('\n', maxLen);
    if (splitAt < maxLen * 0.4) splitAt = maxLen;
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export class TelegramNotifier {
  private config: TelegramConfig;
  private configPath: string;
  private lastAlertByKey = new Map<string, number>();
  private pollTimer: NodeJS.Timeout | null = null;
  private pollContext: TelegramCommandContext | null = null;
  private lastUpdateId = 0;
  private isPolling = false;
  private lastError: string | null = null;
  private lastSentAt = 0;
  private recentMessageHashes = new Map<string, number>();
  private processedUpdateIds = new Set<number>();
  private pollStatePath: string;
  private dedupStatePath: string;

  constructor(dataDir = path.join(process.cwd(), 'data')) {
    this.configPath = path.join(dataDir, 'telegram_config.json');
    this.pollStatePath = path.join(dataDir, '.tg_poll_state.json');
    this.dedupStatePath = path.join(dataDir, '.tg_dedup.json');
    this.config = this.loadConfig();
    this.loadPollState();
  }

  private loadPollState(): void {
    try {
      if (fs.existsSync(this.pollStatePath)) {
        const raw = JSON.parse(fs.readFileSync(this.pollStatePath, 'utf-8')) as { lastUpdateId?: number };
        if (Number.isFinite(raw?.lastUpdateId)) {
          this.lastUpdateId = Number(raw.lastUpdateId);
        }
      }
    } catch {
      // Ignore corrupt poll state
    }
  }

  private savePollState(): void {
    try {
      fs.mkdirSync(path.dirname(this.pollStatePath), { recursive: true });
      fs.writeFileSync(this.pollStatePath, JSON.stringify({ lastUpdateId: this.lastUpdateId }));
    } catch {
      // Non-fatal
    }
  }

  private isCrossProcessDuplicate(dedupKey: string, now: number, windowMs = 30_000): boolean {
    try {
      if (!fs.existsSync(this.dedupStatePath)) return false;
      const map = JSON.parse(fs.readFileSync(this.dedupStatePath, 'utf-8')) as Record<string, number>;
      const prev = map[dedupKey];
      return Boolean(prev && now - prev < windowMs);
    } catch {
      return false;
    }
  }

  private recordCrossProcessSent(dedupKey: string, now: number, windowMs = 30_000): void {
    try {
      let map: Record<string, number> = {};
      if (fs.existsSync(this.dedupStatePath)) {
        map = JSON.parse(fs.readFileSync(this.dedupStatePath, 'utf-8')) as Record<string, number>;
      }
      const pruned: Record<string, number> = {};
      for (const [k, ts] of Object.entries(map)) {
        if (now - ts < windowMs) pruned[k] = ts;
      }
      pruned[dedupKey] = now;
      fs.mkdirSync(path.dirname(this.dedupStatePath), { recursive: true });
      fs.writeFileSync(this.dedupStatePath, JSON.stringify(pruned));
    } catch {
      // Non-fatal
    }
  }

  private loadConfig(): TelegramConfig {
    const defaults: TelegramConfig = {
      enabled: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
      botToken: process.env.TELEGRAM_BOT_TOKEN || '',
      chatId: process.env.TELEGRAM_CHAT_ID || '',
      minScore: Number(process.env.TELEGRAM_MIN_SCORE || 75),
      cooldownMinutes: 15,
      pollingEnabled: process.env.TELEGRAM_POLLING !== 'false'
    };

    try {
      if (fs.existsSync(this.configPath)) {
        const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<TelegramConfig>;
        return {
          ...defaults,
          ...raw,
          pollingEnabled: process.env.TELEGRAM_POLLING === 'false' ? false : (raw.pollingEnabled ?? defaults.pollingEnabled)
        };
      }
    } catch {
      // Ignore corrupt config
    }

    return defaults;
  }

  private saveConfig(): void {
    try {
      writeJsonAtomic(this.configPath, this.config);
    } catch {
      // Ignore disk write failure
    }
  }

  reloadFromDisk(): void {
    this.config = this.loadConfig();
    this.lastError = null;
  }

  private isChatIdPendingPairing(): boolean {
    return !this.config.chatId || isInvalidBotUsernameChatId(this.config.chatId);
  }

  getPublicConfig() {
    const token = this.config.botToken;
    const maskedToken = token.length > 10 ? `${token.slice(0, 6)}...${token.slice(-4)}` : token ? '***' : '';
    const chatIdInvalid = isInvalidBotUsernameChatId(this.config.chatId);
    const configured = Boolean(this.config.botToken && this.config.chatId && !chatIdInvalid);
    return {
      enabled: this.config.enabled,
      configured,
      chatIdValid: Boolean(this.config.chatId) && !chatIdInvalid,
      needsPairing: Boolean(this.config.botToken) && (!this.config.chatId || chatIdInvalid),
      lastError: chatIdInvalid
        ? `Invalid Chat ID "${this.config.chatId}": a Telegram bot cannot message a bot @username. Send /start to your bot and click Auto-Detect Chat ID (or enter your numeric Chat ID from @userinfobot).`
        : this.lastError,
      maskedToken,
      chatId: this.config.chatId,
      minScore: this.config.minScore,
      cooldownMinutes: this.config.cooldownMinutes,
      pollingEnabled: this.config.pollingEnabled !== false
    };
  }

  configure(partial: Partial<TelegramConfig>) {
    if (typeof partial.enabled === 'boolean') this.config.enabled = partial.enabled;
    if (partial.botToken && !partial.botToken.includes('...')) {
      this.config.botToken = partial.botToken.trim();
    }
    if (partial.chatId !== undefined) {
      this.config.chatId = String(partial.chatId).trim();
    }
    if (partial.minScore !== undefined) {
      this.config.minScore = Math.min(100, Math.max(20, Number(partial.minScore)));
    }
    if (partial.cooldownMinutes !== undefined) {
      this.config.cooldownMinutes = Math.max(1, Number(partial.cooldownMinutes));
    }
    if (typeof partial.pollingEnabled === 'boolean') {
      this.config.pollingEnabled = partial.pollingEnabled;
    }

    if (partial.botToken && partial.chatId && !isInvalidBotUsernameChatId(partial.chatId) && partial.enabled === undefined) {
      this.config.enabled = true;
    }

    this.lastError = null;
    this.saveConfig();

    if (this.pollContext && this.config.botToken && this.config.pollingEnabled !== false) {
      this.startCommandPolling(this.pollContext);
    } else if (this.config.pollingEnabled === false) {
      this.stopCommandPolling();
    }

    return this.getPublicConfig();
  }

  async sendFormattedHtml(html: string, dedupKey?: string, dedupMs = 60_000): Promise<{ ok: boolean; error?: string; skipped?: boolean }> {
    if (!this.config.enabled || !this.config.botToken || !this.config.chatId) {
      return { ok: false, skipped: true };
    }
    if (dedupKey) {
      const now = Date.now();
      const prev = this.lastAlertByKey.get(dedupKey);
      if (prev && now - prev < dedupMs) {
        return { ok: true, skipped: true };
      }
      this.lastAlertByKey.set(dedupKey, now);
    }
    return this.sendChunkedMessage(html, this.config.chatId);
  }

  getLastSentAt(): number {
    return this.lastSentAt;
  }

  async sendRawMessage(text: string, targetChatId?: string): Promise<{ ok: boolean; error?: string }> {
    const chatId = targetChatId || this.config.chatId;
    if (!this.config.botToken || !chatId) {
      const error = 'Telegram Bot Token or Chat ID is not configured.';
      this.lastError = error;
      return { ok: false, error };
    }
    if (isInvalidBotUsernameChatId(chatId)) {
      const error = `Invalid Chat ID "${chatId}": Telegram bots cannot send messages to a bot @username. Open your bot in Telegram, press Start (/start), and click Auto-Detect Chat ID.`;
      this.lastError = error;
      return { ok: false, error };
    }

    const dedupKey = `${chatId}:${text.replace(/\s+/g, ' ').trim()}`;
    const now = Date.now();
    const prevSent = this.recentMessageHashes.get(dedupKey);
    if (prevSent && now - prevSent < 45_000) {
      return { ok: true };
    }
    if (this.isCrossProcessDuplicate(dedupKey, now, 30_000)) {
      return { ok: true };
    }

    try {
      const url = `https://api.telegram.org/bot${this.config.botToken}/sendMessage`;
      const postMessage = async (useHtml: boolean) => {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(10_000),
          body: JSON.stringify({
            chat_id: chatId,
            text: useHtml ? text : text.replace(/<[^>]+>/g, ''),
            ...(useHtml ? { parse_mode: 'HTML' } : {}),
            disable_web_page_preview: true
          })
        });
        const json = (await res.json()) as { ok?: boolean; description?: string };
        return { res, json };
      };

      let { res, json } = await postMessage(true);
      if ((!res.ok || !json.ok) && /parse entities/i.test(json.description || '')) {
        ({ res, json } = await postMessage(false));
      }

      if (!res.ok || !json.ok) {
        const error = json.description || `Telegram HTTP ${res.status}`;
        this.lastError = error;
        return { ok: false, error };
      }
      this.recentMessageHashes.set(dedupKey, now);
      if (this.recentMessageHashes.size > 100) {
        for (const [k, ts] of this.recentMessageHashes.entries()) {
          if (now - ts >= 45_000) this.recentMessageHashes.delete(k);
        }
      }
      this.recordCrossProcessSent(dedupKey, now, 30_000);
      this.lastError = null;
      this.lastSentAt = Date.now();
      return { ok: true };
    } catch (err: any) {
      const error = err?.message || 'Network error sending Telegram message';
      this.lastError = error;
      return { ok: false, error };
    }
  }

  /**
   * Handles interactive Telegram bot commands:
   * /start, /status, /balance, /positions, /pnl, /trades, /analysis, /risk, /pause, /resume, /report, /ask, /chat, /clear, /help
   */
  private async sendChatAction(chatId: string, action = 'typing'): Promise<void> {
    if (!this.config.botToken || !chatId) return;
    try {
      await fetch(`https://api.telegram.org/bot${this.config.botToken}/sendChatAction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(5_000),
        body: JSON.stringify({ chat_id: chatId, action })
      });
    } catch {
      // Non-critical UI indicator
    }
  }

  private async sendChunkedMessage(html: string, chatId: string): Promise<{ ok: boolean; error?: string }> {
    const chunks = splitTelegramHtmlChunks(html, 3900);
    if (chunks.length === 0) return { ok: true };
    let lastRes: { ok: boolean; error?: string } = { ok: true };
    for (const chunk of chunks) {
      lastRes = await this.sendRawMessage(chunk, chatId);
      if (!lastRes.ok) return lastRes;
    }
    return lastRes;
  }

  private async askViaChatAgent(question: string, chatId: string, ctx: TelegramCommandContext): Promise<string> {
    if (!ctx.askChatAgent) {
      return `🤖 Chat Agent is not connected in this context. Try /analysis or /status.`;
    }
    try {
      const res = await ctx.askChatAgent(question, chatId);
      const formatted = formatMarkdownForTelegramHtml(res.reply);
      const metaParts = [
        res.symbol ? `${res.symbol}${res.timeframe ? ` (${res.timeframe})` : ''}` : '',
        res.mode || ''
      ].filter(Boolean);
      const footer = metaParts.length > 0 ? `\n\n🧠 <i>${escapeTelegramHtml(metaParts.join(' · '))}</i>` : '';
      return `${formatted || 'No response generated.'}${footer}`;
    } catch (err: any) {
      return `⚠️ <b>Chat Agent Error:</b> <code>${escapeTelegramHtml(err?.message || 'Failed to analyze')}</code>`;
    }
  }

  async handleCommandText(rawText: string, ctx: TelegramCommandContext, chatId = this.config.chatId): Promise<string> {
    const trimmed = rawText.trim();
    const firstSpace = trimmed.search(/\s/);
    const cmdToken = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
    const argText = firstSpace === -1 ? '' : trimmed.slice(firstSpace).trim();
    const cmd = cmdToken.split('@')[0].toLowerCase();
    const s = ctx.getState();

    switch (cmd) {
      case '/start': {
        await ctx.startBot();
        return [
          `🚀 <b>AetherQuant Bot Started</b>`,
          `Pair: <b>${escapeTelegramHtml(s.symbol)}</b> (${escapeTelegramHtml(s.timeframe)})`,
          `Strategy: ${escapeTelegramHtml(s.strategyName)}`,
          `Equity: <code>$${s.equity.toFixed(2)}</code>`,
          `💬 <b>AI Chat Agent Connected!</b> Send any question directly (e.g. <i>"Analyze XAUUSD 15m"</i> or <i>"/ask scan setups"</i>).`,
          `Commands: /status /balance /positions /pnl /trades /analysis /risk /ask /clear /pause /resume /report /help`
        ].join('\n');
      }
      case '/ask':
      case '/chat': {
        if (!argText) {
          return `💬 Ask anything after <code>${cmd}</code>, e.g.:\n<code>/ask Analyze XAUUSD 15m</code>\nor just type your message directly without a slash!`;
        }
        return this.askViaChatAgent(argText, chatId, ctx);
      }
      case '/clear':
      case '/reset_chat': {
        ctx.clearChatHistory?.(chatId);
        return `🧹 <b>Chat Agent memory cleared.</b> Start a fresh question anytime.`;
      }
      case '/help': {
        return [
          `🤖 <b>AetherQuant Telegram &amp; AI Chat Agent</b>`,
          ``,
          `💬 <b>Direct Chat:</b> Type any trading question (e.g. <i>"Analyze BTC 1h"</i>, <i>"Scan watchlist"</i>, <i>"Why did you close gold?"</i>) or use <code>/ask &lt;question&gt;</code>.`,
          `🧹 <b>Reset Memory:</b> /clear`,
          `📡 <b>Worker Controls:</b> /start /pause /resume /status`,
          `💼 <b>Portfolio:</b> /balance /positions /pnl /trades /risk /report /analysis`
        ].join('\n');
      }
      case '/pause': {
        ctx.pauseBot();
        return `⏸️ <b>Trading PAUSED.</b> Existing positions continue to be monitored for SL/TP.`;
      }
      case '/resume': {
        ctx.resumeBot();
        return `▶️ <b>Trading RESUMED.</b> Autonomous scanning active.`;
      }
      case '/status': {
        const statusStr = s.circuitBreakerTriggered
          ? '🛑 CIRCUIT BREAKER LOCKED'
          : s.paused
            ? '⏸️ PAUSED'
            : s.running
              ? '🟢 ACTIVE'
              : '⚪ STOPPED';
        return [
          `📡 <b>Bot Status:</b> ${statusStr}`,
          `<b>Active Chart:</b> ${escapeTelegramHtml(s.symbol)} (${escapeTelegramHtml(s.timeframe)}) @ $${s.lastPrice.toFixed(2)}`,
          `<b>Strategy:</b> ${escapeTelegramHtml(s.strategyName)}`,
          `<b>Regime:</b> ${escapeTelegramHtml(s.lastMarketRegime?.summary || 'Scanning...')}`,
          `<b>Open Positions:</b> ${s.positions.length}`,
          `<b>Last Signal:</b> ${s.lastSignal ? `${escapeTelegramHtml(s.lastSignal.type)} — ${escapeTelegramHtml(s.lastSignal.reason)}` : 'None'}`
        ].join('\n');
      }
      case '/balance': {
        const r = s.riskState;
        return [
          `💼 <b>Account Balance & Equity</b>`,
          `<b>Equity:</b> <code>$${s.equity.toFixed(2)}</code>`,
          `<b>Available Cash:</b> <code>$${s.cashBalance.toFixed(2)}</code>`,
          `<b>Initial Capital:</b> <code>$${s.initialBalance.toFixed(2)}</code>`,
          r ? `<b>Daily P&L:</b> ${r.dailyPnl >= 0 ? '+' : ''}$${r.dailyPnl.toFixed(2)} (${r.dailyPnlPercent.toFixed(2)}%)` : ''
        ].filter(Boolean).join('\n');
      }
      case '/positions': {
        if (s.positions.length === 0) {
          return `📭 <b>No active positions.</b>`;
        }
        const lines = s.positions.map(p => {
          const side = p.side || 'LONG';
          return `• <b>${side} ${p.symbol}</b> | Qty: ${p.amount.toFixed(4)} | Entry: <code>$${p.entryPrice.toFixed(2)}</code> | SL: <code>$${p.stopLoss?.toFixed(2) ?? 'N/A'}</code> | TP: <code>$${p.takeProfit?.toFixed(2) ?? 'N/A'}</code>`;
        });
        return [`📌 <b>Active Positions (${s.positions.length})</b>`, ...lines].join('\n');
      }
      case '/pnl': {
        const totalNet = s.realizedPnl + s.unrealizedPnl;
        return [
          `📊 <b>Profit & Loss Summary</b>`,
          `<b>Realized PnL:</b> ${s.realizedPnl >= 0 ? '+' : ''}$${s.realizedPnl.toFixed(2)}`,
          `<b>Unrealized PnL:</b> ${s.unrealizedPnl >= 0 ? '+' : ''}$${s.unrealizedPnl.toFixed(2)}`,
          `<b>Total Net PnL:</b> <b>${totalNet >= 0 ? '+' : ''}$${totalNet.toFixed(2)}</b>`,
          `<b>Win Rate:</b> ${s.winRate.toFixed(1)}% (${s.trades.length} trades)`
        ].join('\n');
      }
      case '/trades': {
        if (s.trades.length === 0) {
          return `📜 <b>No closed trades yet.</b>`;
        }
        const recent = s.trades.slice(0, 6).map(t =>
          `• ${escapeTelegramHtml(t.type)} <b>${escapeTelegramHtml(t.symbol || s.symbol)}</b>: ${t.pnl >= 0 ? '✅ +' : '❌ '}$${t.pnl.toFixed(2)} (${t.pnlPercent.toFixed(2)}%) · <i>${escapeTelegramHtml(t.exitReason)}</i>`
        );
        return [`📜 <b>Recent Trades</b>`, ...recent].join('\n');
      }
      case '/analysis': {
        if (ctx.getAnalystSummary) {
          return await ctx.getAnalystSummary();
        }
        return [
          `🧠 <b>Market Analysis (${escapeTelegramHtml(s.symbol)})</b>`,
          `<b>Regime:</b> ${escapeTelegramHtml(s.lastMarketRegime?.summary || 'Unknown')}`,
          `<b>Signal:</b> ${s.lastSignal ? `${escapeTelegramHtml(s.lastSignal.type)} — ${escapeTelegramHtml(s.lastSignal.reason)}` : 'HOLD'}`
        ].join('\n');
      }
      case '/risk': {
        const cfg = s.riskConfig;
        const st = s.riskState;
        return [
          `🛡️ <b>Risk Parameters & Guard State</b>`,
          cfg ? `• Risk/Trade: <b>${cfg.riskPerTradePercent}%</b> | Min R:R: <b>1:${cfg.minRiskRewardRatio}</b>` : '',
          cfg ? `• Max Daily Loss: <b>${cfg.maxDailyLossPercent}%</b> | Max Daily Trades: <b>${cfg.maxDailyTrades}</b>` : '',
          cfg ? `• Max Consec. Losses: <b>${cfg.maxConsecutiveLosses}</b> | Cooldown: <b>${cfg.lossCooldownMinutes}m</b>` : '',
          st ? `• Today Trades: ${st.dailyTradesCount} | Consec Losses: ${st.consecutiveLosses} | Heat: ${st.portfolioHeatPercent}%` : '',
          st ? `• Kill Switch: ${st.emergencyShutdown ? '🚨 ACTIVE' : '✅ CLEAR'}` : ''
        ].filter(Boolean).join('\n');
      }
      case '/report': {
        const rep = PerformanceAnalyticsEngine.analyze(s.trades, s.initialBalance);
        return this.formatPerformanceReport(rep);
      }
      case '/predict': {
        if (ctx.getPredictionsSummary) {
          return await ctx.getPredictionsSummary(argText || undefined);
        }
        return '🔮 Multi-agent prediction engine is not attached.';
      }
      case '/premarket': {
        if (ctx.getPreMarketSummary) {
          return await ctx.getPreMarketSummary();
        }
        return '🔔 Pre-market scheduler is not attached.';
      }
      default:
        return `ℹ️ Send any message to talk to the AI Chat Agent, or use:\n/start /status /balance /positions /pnl /trades /analysis /risk /predict /premarket /ask /clear /pause /resume /report /help`;
    }
  }

  async handleIncomingText(rawText: string, chatId: string, ctx: TelegramCommandContext): Promise<string> {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('/')) {
      const cmd = trimmed.split(/\s+/)[0].split('@')[0].toLowerCase();
      if (cmd === '/ask' || cmd === '/chat' || cmd === '/analysis') {
        await this.sendChatAction(chatId, 'typing');
      }
      return this.handleCommandText(trimmed, ctx, chatId);
    }
    if (ctx.askChatAgent) {
      await this.sendChatAction(chatId, 'typing');
      return this.askViaChatAgent(trimmed, chatId, ctx);
    }
    return `ℹ️ Available commands:\n/start /status /balance /positions /pnl /trades /analysis /risk /pause /resume /report`;
  }

  formatPerformanceReport(rep: PerformanceReport): string {
    return [
      `📈 <b>AetherQuant Performance Report</b>`,
      `<b>Trades:</b> ${rep.totalTrades} (${rep.winningTrades}W / ${rep.losingTrades}L) · <b>Win Rate:</b> ${rep.winRate}%`,
      `<b>Net PnL:</b> ${rep.netPnl >= 0 ? '+' : ''}$${rep.netPnl.toFixed(2)} (${rep.netPnlPercent}%)`,
      `<b>Profit Factor:</b> ${rep.profitFactor} · <b>Expectancy:</b> $${rep.expectancy.toFixed(2)}`,
      `<b>Sharpe:</b> ${rep.sharpeRatio} · <b>Sortino:</b> ${rep.sortinoRatio} · <b>Max DD:</b> ${rep.maxDrawdownPercent}%`,
      `<b>Avg Win:</b> $${rep.avgWinningTrade.toFixed(2)} · <b>Avg Loss:</b> $${rep.avgLosingTrade.toFixed(2)} · <b>Realized R:R:</b> 1:${rep.realizedRiskReward}`,
      `<b>Streaks:</b> Max ${rep.maxConsecutiveWins}W / ${rep.maxConsecutiveLosses}L`,
      `<b>Costs:</b> Fees $${rep.totalFeesPaid.toFixed(2)} · Slippage $${rep.totalSlippageCost.toFixed(2)}`
    ].join('\n');
  }

  async sendDailySummary(rep: PerformanceReport, riskState?: RiskStateSnapshot): Promise<void> {
    if (!this.config.enabled || !this.config.botToken || !this.config.chatId) return;
    const header = `🗓️ <b>Daily Trading Summary (${riskState?.dayKey || new Date().toISOString().slice(0, 10)})</b>`;
    const dailyLine = riskState
      ? `<b>Today PnL:</b> ${riskState.dailyPnl >= 0 ? '+' : ''}$${riskState.dailyPnl.toFixed(2)} (${riskState.dailyPnlPercent}%) · Trades Today: ${riskState.dailyTradesCount}`
      : '';
    await this.sendRawMessage([header, dailyLine, '', this.formatPerformanceReport(rep)].filter(Boolean).join('\n'));
  }

  private isPythonControlCenterActive(): boolean {
    if (String(process.env.TELEGRAM_CONTROL_CENTER || '').toLowerCase() === 'python') {
      return true;
    }
    try {
      const hbPath = path.join(path.dirname(this.configPath), '.tg_ctrl.heartbeat');
      if (fs.existsSync(hbPath)) {
        const stat = fs.statSync(hbPath);
        if (Date.now() - stat.mtimeMs < 30_000) {
          return true;
        }
      }
    } catch {
      // Ignore heartbeat read errors
    }
    return false;
  }

  startCommandPolling(ctx: TelegramCommandContext, intervalMs = 4000): void {
    this.pollContext = ctx;
    if (this.isPythonControlCenterActive()) {
      this.stopCommandPolling();
      return;
    }
    if (this.pollTimer || this.config.pollingEnabled === false) return;
    if (!this.config.botToken) return;

    this.pollTimer = setInterval(async () => {
      if (this.isPythonControlCenterActive()) {
        this.stopCommandPolling();
        return;
      }
      if (this.isPolling || !this.config.botToken) return;
      this.isPolling = true;
      try {
        const url = `https://api.telegram.org/bot${this.config.botToken}/getUpdates?offset=${this.lastUpdateId + 1}&timeout=1&allowed_updates=["message"]`;
        const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
        const data = (await res.json()) as { ok?: boolean; result?: any[]; description?: string };
        if (!res.ok || !data.ok || !Array.isArray(data.result)) {
          if (res.status === 409) {
            this.lastError = '409 Conflict: another Trading Worker instance is polling this Telegram bot. Stop the duplicate instance (or set TELEGRAM_POLLING=false on your laptop when running 24/7 in the cloud).';
          } else if (data?.description) {
            this.lastError = data.description;
          }
          return;
        }

        for (const upd of data.result) {
          const updId = Number(upd.update_id || 0);
          if (updId > 0 && (updId <= this.lastUpdateId || this.processedUpdateIds.has(updId))) {
            continue;
          }
          if (updId > 0) {
            this.processedUpdateIds.add(updId);
            if (this.processedUpdateIds.size > 200) {
              const first = this.processedUpdateIds.values().next().value;
              if (first !== undefined) this.processedUpdateIds.delete(first);
            }
            this.lastUpdateId = Math.max(this.lastUpdateId, updId);
            this.savePollState();
          }
          const msg = upd.message || upd.edited_message;
          const chatId = msg?.chat?.id ? String(msg.chat.id) : '';
          const text = typeof msg?.text === 'string' ? msg.text : '';
          const isFromBot = Boolean(msg?.from?.is_bot);
          if (!chatId || isFromBot) continue;

          // Auto-pair the first real user chat when chatId is missing or mistakenly set to @...bot
          if (this.isChatIdPendingPairing()) {
            this.config.chatId = chatId;
            this.config.enabled = true;
            this.lastError = null;
            this.saveConfig();

            const welcomeHeader = `✅ <b>AetherQuant Telegram Linked!</b>\nYour Chat ID (<code>${chatId}</code>) is saved and alerts + AI Chat Agent are active.`;
            if (text.startsWith('/')) {
              const reply = await this.handleIncomingText(text, chatId, ctx);
              await this.sendChunkedMessage(`${welcomeHeader}\n\n${reply}`, chatId);
            } else if (text.trim()) {
              const reply = await this.handleIncomingText(text, chatId, ctx);
              await this.sendChunkedMessage(`${welcomeHeader}\n\n${reply}`, chatId);
            } else {
              await this.sendRawMessage(
                `${welcomeHeader}\n\n💬 Ask me anything about the markets directly, or use /help.`,
                chatId
              );
            }
            continue;
          }

          if (!text.trim()) continue;
          // Only respond to authorized configured chatId
          if (chatId !== this.config.chatId) continue;

          const reply = await this.handleIncomingText(text, chatId, ctx);
          if (reply) {
            await this.sendChunkedMessage(reply, chatId);
          }
        }
      } catch {
        // Ignore transient Telegram polling errors
      } finally {
        this.isPolling = false;
      }
    }, Math.max(2500, intervalMs));
    this.pollTimer.unref?.();
  }

  async detectAndPairChatId(): Promise<{ ok: boolean; chatId?: string; botUsername?: string; error?: string }> {
    if (!this.config.botToken) {
      return { ok: false, error: 'Telegram Bot Token is not configured.' };
    }

    try {
      const meRes = await fetch(`https://api.telegram.org/bot${this.config.botToken}/getMe`, {
        signal: AbortSignal.timeout(10_000)
      });
      const meJson = (await meRes.json()) as { ok?: boolean; result?: { username?: string }; description?: string };
      if (!meRes.ok || !meJson.ok) {
        const err = meJson.description || `Invalid bot token (HTTP ${meRes.status})`;
        this.lastError = err;
        return { ok: false, error: err };
      }

      const botUsername = meJson.result?.username || '';
      const updRes = await fetch(
        `https://api.telegram.org/bot${this.config.botToken}/getUpdates?offset=${this.lastUpdateId + 1}&limit=20&timeout=0&allowed_updates=["message"]`,
        { signal: AbortSignal.timeout(10_000) }
      );
      const updJson = (await updRes.json()) as { ok?: boolean; result?: any[]; description?: string };
      if (!updRes.ok || !updJson.ok) {
        const err = updJson.description || `Telegram HTTP ${updRes.status}`;
        this.lastError = err;
        return { ok: false, botUsername, error: err };
      }

      const updates = Array.isArray(updJson.result) ? updJson.result : [];
      let detectedChatId = '';
      for (const upd of updates) {
        this.lastUpdateId = Math.max(this.lastUpdateId, Number(upd.update_id || 0));
        const msg = upd.message || upd.edited_message;
        if (msg?.chat?.id && !msg?.from?.is_bot) {
          detectedChatId = String(msg.chat.id);
        }
      }

      if (detectedChatId) {
        this.config.chatId = detectedChatId;
        this.config.enabled = true;
        this.lastError = null;
        this.saveConfig();
        await this.sendRawMessage(
          `✅ <b>AetherQuant Telegram Bridge Connected!</b>\nPaired Chat ID: <code>${detectedChatId}</code>\n\nAvailable commands: /start /status /balance /positions /pnl /trades /analysis /risk /pause /resume /report`,
          detectedChatId
        );
        return { ok: true, chatId: detectedChatId, botUsername };
      }

      if (!this.isChatIdPendingPairing()) {
        return { ok: true, chatId: this.config.chatId, botUsername };
      }

      const handleHint = botUsername ? `@${botUsername}` : 'your Telegram bot';
      const err = `No message received by ${handleHint} yet. Open ${handleHint} in Telegram, tap Start (/start), and click Auto-Detect Chat ID again.`;
      this.lastError = err;
      return { ok: false, botUsername, error: err };
    } catch (err: any) {
      const error = err?.message || 'Network error contacting Telegram API';
      this.lastError = error;
      return { ok: false, error };
    }
  }

  stopCommandPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  formatEntryMessage(payload: EntryAlertPayload): string {
    const d = payload.diagnostics;
    const entry = payload.price;
    const sl = payload.stopLoss || d?.suggestedStopLoss || entry * 0.99;
    const tp = payload.takeProfit || d?.suggestedTakeProfit || entry * 1.025;
    const slPct = (((sl - entry) / entry) * 100).toFixed(2);
    const tpPct = (((tp - entry) / entry) * 100).toFixed(2);
    const risk = Math.abs(entry - sl);
    const reward = Math.abs(tp - entry);
    const rr = risk > 0 ? (reward / risk).toFixed(2) : '2.50';

    const score = d?.score ?? 80;
    const quality = d?.entryQuality ?? 'A+ ENTRY';
    const structure = d?.structureState ?? 'SWEEP_RECLAIM';

    const checklistLines = d
      ? [
          `• EMA Structure: ${d.emaAligned ? '✅ PASS' : '⏳ WAIT'}`,
          `• VWAP Reaction: ${d.vwapReaction ? '✅ PASS' : '⏳ WAIT'} ($${d.vwap.toFixed(2)})`,
          `• Liquidity Sweep: ${d.liquiditySwept ? '✅ PASS' : '⏳ WAIT'} (SSL $${d.sellSideLiquidity.toFixed(2)})`,
          `• Rejection Wick: ${d.wickConfirmed ? '✅ PASS' : '⏳ WAIT'}`
        ].join('\n')
      : '• Structure Trigger Confirmed';

    return [
      `🚨 <b>AETHERQUANT — ${escapeTelegramHtml(quality)} DETECTED</b>`,
      ``,
      `<b>Asset:</b> ${escapeTelegramHtml(payload.symbol)} (${escapeTelegramHtml(payload.timeframe)})`,
      `<b>Structure:</b> ${escapeTelegramHtml(structure)} · <b>Score:</b> ${score}/100`,
      ``,
      `📍 <b>Entry Price:</b> <code>$${entry.toFixed(2)}</code>`,
      `🛑 <b>Stop Loss (SL):</b> <code>$${sl.toFixed(2)}</code> (${slPct}%)`,
      `🎯 <b>Take Profit (TP):</b> <code>$${tp.toFixed(2)}</code> (+${tpPct}% | 1:${rr} R:R)`,
      ``,
      `<b>Confluence Checklist:</b>`,
      checklistLines,
      ``,
      `📝 <i>${escapeTelegramHtml(payload.reason)}</i>`
    ].join('\n');
  }

  async notifyEntrySetup(payload: EntryAlertPayload, force = false): Promise<{ sent: boolean; reason: string; preview: string }> {
    const preview = this.formatEntryMessage(payload);

    if (!force && !this.config.enabled) {
      return { sent: false, reason: 'Telegram alerts disabled', preview };
    }
    if (!this.config.botToken || !this.config.chatId) {
      return { sent: false, reason: 'Telegram credentials missing', preview };
    }

    const score = payload.diagnostics?.score ?? 100;
    if (!force && score < this.config.minScore) {
      return { sent: false, reason: `Score ${score}% below threshold ${this.config.minScore}%`, preview };
    }

    const dedupKey = `${payload.symbol}:${payload.timeframe}:${payload.candleTimestamp || 'manual'}`;
    const lastSent = this.lastAlertByKey.get(dedupKey);
    const cooldownMs = this.config.cooldownMinutes * 60 * 1000;

    if (!force && lastSent && Date.now() - lastSent < cooldownMs) {
      return { sent: false, reason: 'Cooldown active for this setup', preview };
    }

    const result = await this.sendRawMessage(preview);
    if (result.ok) {
      this.lastAlertByKey.set(dedupKey, Date.now());
      return { sent: true, reason: 'Telegram message delivered', preview };
    }
    return { sent: false, reason: result.error || 'Telegram delivery failed', preview };
  }

  formatTradeIndicationMessage(ind: TradeIndication): string {
    const fmt = (n: number) => (Math.abs(n) < 10 ? n.toFixed(4) : n.toFixed(2));
    const icon =
      ind.indication === 'STRONG_BUY' || ind.indication === 'BUY'
        ? '🟢'
        : ind.indication === 'STRONG_SELL' || ind.indication === 'SELL'
          ? '🔴'
          : '🟡';
    const pillarLine = ind.pillars
      .map(p => {
        const dot = p.state === 'BULLISH' ? '🟢' : p.state === 'BEARISH' || p.state === 'BLOCKED' ? '🔴' : '⚪';
        return `${dot} ${escapeTelegramHtml(p.name.split(' ')[0])}`;
      })
      .join('  ');

    const lines: string[] = [
      `${icon} <b>AETHERQUANT INDICATION — ${escapeTelegramHtml(ind.indication.replace('_', ' '))}</b>`,
      `<b>${escapeTelegramHtml(ind.symbol)}</b> (${escapeTelegramHtml(ind.timeframe)}) · Spot <code>${fmt(ind.price)}</code>`,
      `Grade: <b>${escapeTelegramHtml(ind.edgeGrade)}</b> · Confidence: <b>${ind.confidence}%</b> · Regime: <code>${escapeTelegramHtml(ind.regime)}</code>`,
      ``,
      `<b>5-Pillar Check:</b> ${pillarLine}`
    ];

    if (ind.actionPlan) {
      const p = ind.actionPlan;
      lines.push(
        ``,
        `🎯 <b>Trade Plan (${escapeTelegramHtml(p.side)})</b>`,
        `• Entry: <code>${fmt(p.entry)}</code> (Fib Pullback: <code>${fmt(p.pullbackZone.low)}–${fmt(p.pullbackZone.high)}</code>)`,
        `• Stop-Loss: <code>${fmt(p.stopLoss)}</code>`,
        `• Targets: TP1 <code>${fmt(p.tp1)}</code> · TP2 <code>${fmt(p.tp2)}</code> · TP3 <code>${fmt(p.tp3)}</code>`,
        `• Break-Even: <code>${fmt(p.breakEven)}</code>`,
        `• Size: <code>${p.recommendedUnits} u</code> (Risk <code>$${p.riskUsd.toFixed(2)}</code> · Net R:R <code>1:${p.netRiskReward}</code> · EV <code>${p.expectedValueR >= 0 ? '+' : ''}${p.expectedValueR}R</code>)`
      );
    }

    if (ind.reasonsFor.length > 0) {
      lines.push(``, `<b>Why:</b>`);
      for (const r of ind.reasonsFor.slice(0, 4)) {
        lines.push(`✓ ${escapeTelegramHtml(r)}`);
      }
    }

    if (ind.risksAndBlockers.length > 0) {
      lines.push(``, `<b>Risks &amp; Guardrails:</b>`);
      for (const w of ind.risksAndBlockers.slice(0, 3)) {
        lines.push(`⚠️ ${escapeTelegramHtml(w)}`);
      }
    }

    lines.push(``, `🧠 <i>${ind.activeSkillsCount} active skills · ${escapeTelegramHtml(ind.headline)}</i>`);
    return lines.join('\n');
  }

  async notifyTradeIndication(
    ind: TradeIndication,
    force = false
  ): Promise<{ sent: boolean; reason: string; preview: string }> {
    const preview = this.formatTradeIndicationMessage(ind);

    if (!force && !this.config.enabled) {
      return { sent: false, reason: 'Telegram alerts disabled', preview };
    }
    if (!this.config.botToken || !this.config.chatId) {
      return { sent: false, reason: 'Telegram credentials missing (configure bot token & chat ID in System/Telegram settings)', preview };
    }
    if (!force && ind.indication === 'WAIT') {
      return { sent: false, reason: 'Skipping auto-alert for WAIT indication', preview };
    }
    if (!force && ind.confidence < this.config.minScore) {
      return { sent: false, reason: `Confidence ${ind.confidence}% below threshold ${this.config.minScore}%`, preview };
    }

    const dedupKey = `IND:${ind.symbol}:${ind.timeframe}:${ind.indication}`;
    const lastSent = this.lastAlertByKey.get(dedupKey);
    const cooldownMs = this.config.cooldownMinutes * 60 * 1000;
    if (!force && lastSent && Date.now() - lastSent < cooldownMs) {
      return { sent: false, reason: 'Cooldown active for this indication', preview };
    }

    const result = await this.sendRawMessage(preview);
    if (result.ok) {
      this.lastAlertByKey.set(dedupKey, Date.now());
      return { sent: true, reason: 'Trade indication sent to Telegram', preview };
    }
    return { sent: false, reason: result.error || 'Telegram delivery failed', preview };
  }

  async notifyTradeEvent(title: string, details: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.config.enabled || !this.config.botToken || !this.config.chatId) {
      return { ok: false, error: 'Telegram alerts disabled or unconfigured' };
    }
    return this.sendRawMessage(`🤖 <b>${escapeTelegramHtml(title)}</b>\n${details}`);
  }

  async notifyWarningSignal(params: {
    kind: 'SETUP_WARMING' | 'TRAP_WARNING';
    symbol: string;
    timeframe: string;
    direction?: 'LONG' | 'SHORT' | 'NEUTRAL';
    price: number;
    score?: number;
    summary: string;
    entry?: number;
    stopLoss?: number;
    takeProfit?: number;
    diagnostics?: SetupDiagnostics;
    cooldownMinutes?: number;
  }): Promise<{ sent: boolean; reason: string }> {
    if (!this.config.enabled || !this.config.botToken || !this.config.chatId) {
      return { sent: false, reason: 'Telegram alerts disabled or unconfigured' };
    }

    const dedupKey = `WARN:${params.kind}:${params.symbol}:${params.timeframe}`;
    const cooldownMs = Math.max(5, params.cooldownMinutes ?? 15) * 60 * 1000;
    const prev = this.lastAlertByKey.get(dedupKey);
    if (prev && Date.now() - prev < cooldownMs) {
      return { sent: false, reason: 'Warning cooldown active' };
    }

    const dirBadge = params.direction === 'LONG' ? '🟢 LONG' : params.direction === 'SHORT' ? '🔴 SHORT' : '🟡 WATCH';
    const d = params.diagnostics;
    const lines: string[] = [];

    if (params.kind === 'SETUP_WARMING') {
      lines.push(`🔥 <b>WARMING SIGNAL — A+ SETUP FORMING</b>`);
      lines.push(``);
      lines.push(`<b>Asset:</b> ${escapeTelegramHtml(params.symbol)} (${escapeTelegramHtml(params.timeframe)}) · ${dirBadge}`);
      if (params.score !== undefined) {
        lines.push(`<b>Score:</b> ${params.score}/100 (approaching A+ threshold)`);
      }
      lines.push(`📍 <b>Current Price:</b> <code>${params.price.toFixed(4)}</code>`);
      if (params.entry && params.stopLoss && params.takeProfit) {
        lines.push(`🎯 <b>Projected Plan:</b> Entry <code>${params.entry.toFixed(4)}</code> | SL <code>${params.stopLoss.toFixed(4)}</code> | TP <code>${params.takeProfit.toFixed(4)}</code>`);
      }
      if (d) {
        lines.push(``);
        lines.push(`<b>Pre-Entry Checklist:</b>`);
        lines.push(`• EMA Structure: ${d.emaAligned ? '✅ PASS' : '⏳ FORMING'}`);
        lines.push(`• VWAP Reaction: ${d.vwapReaction ? '✅ PASS' : '⏳ FORMING'}`);
        lines.push(`• Liquidity Sweep: ${d.liquiditySwept ? '✅ PASS' : '⏳ FORMING'}`);
        lines.push(`• Rejection Wick: ${d.wickConfirmed ? '✅ PASS' : '⏳ FORMING'}`);
      }
      lines.push(``);
      lines.push(`⚠️ <i>${escapeTelegramHtml(params.summary)}</i>`);
    } else {
      lines.push(`⚠️ <b>WARNING SIGNAL — TRAP / VOLATILITY ALERT</b>`);
      lines.push(``);
      lines.push(`<b>Asset:</b> ${escapeTelegramHtml(params.symbol)} (${escapeTelegramHtml(params.timeframe)})`);
      lines.push(`📍 <b>Price:</b> <code>${params.price.toFixed(4)}</code>`);
      lines.push(`🚨 <b>Alert:</b> ${escapeTelegramHtml(params.summary)}`);
    }

    const res = await this.sendRawMessage(lines.join('\n'));
    if (res.ok) {
      this.lastAlertByKey.set(dedupKey, Date.now());
      return { sent: true, reason: 'Warning signal delivered' };
    }
    return { sent: false, reason: res.error || 'Telegram delivery failed' };
  }

  formatDexRiskMessage(report: TokenRiskReport): string {
    const liq = report.market.liquidityTotalUsd != null
      ? `$${report.market.liquidityTotalUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
      : 'N/A';
    const mcap = report.market.marketCapUsd != null
      ? `$${report.market.marketCapUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
      : 'N/A';
    const fdv = report.market.fdvUsd != null
      ? `$${report.market.fdvUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
      : 'N/A';
    const flags = report.redFlags.length > 0
      ? report.redFlags.map(f => `• 🚩 ${f}`).join('\n')
      : '• ✅ No hard red flags';

    return [
      `🛡️ <b>AETHERQUANT DEX SHIELD — ${report.verdict}</b>`,
      ``,
      `<b>Token:</b> ${report.symbol} (${report.name})`,
      `<b>Mint:</b> <code>${report.mint}</code>`,
      `<b>Safety Score:</b> ${report.score}/100 · <b>Trade Guard:</b> ${report.tradeAllowed ? 'ALLOW' : 'BLOCK'}`,
      ``,
      `💧 <b>Liquidity:</b> ${liq} (${report.market.liquidityPoolCount} pools)`,
      `📊 <b>MCap:</b> ${mcap} · <b>FDV:</b> ${fdv}`,
      `📉 <b>Est. Top Holder Sell Impact:</b> -${report.sellImpactEstimate.topHolderDropPct}%`,
      ``,
      `<b>Risk Flags:</b>`,
      flags
    ].join('\n');
  }

  async notifyDexRiskReport(report: TokenRiskReport, force = true): Promise<{ sent: boolean; reason: string; preview: string }> {
    const preview = this.formatDexRiskMessage(report);
    if (!force && !this.config.enabled) {
      return { sent: false, reason: 'Telegram alerts disabled', preview };
    }
    if (!this.config.botToken || !this.config.chatId) {
      return { sent: false, reason: 'Telegram credentials missing', preview };
    }
    const res = await this.sendRawMessage(preview);
    return res.ok
      ? { sent: true, reason: 'DEX risk report delivered', preview }
      : { sent: false, reason: res.error || 'Telegram delivery failed', preview };
  }

  async sendHtmlNotification(html: string, force = false): Promise<{ sent: boolean; reason: string; preview: string }> {
    const preview = String(html || '').trim();
    if (!force && !this.config.enabled) {
      return { sent: false, reason: 'Telegram alerts disabled', preview };
    }
    if (!this.config.botToken || !this.config.chatId) {
      return { sent: false, reason: 'Telegram credentials missing', preview };
    }
    const res = await this.sendRawMessage(preview);
    return res.ok
      ? { sent: true, reason: 'Notification delivered', preview }
      : { sent: false, reason: res.error || 'Telegram delivery failed', preview };
  }

  async sendTestMessage(): Promise<{ ok: boolean; error?: string }> {
    return this.sendRawMessage(
      `✅ <b>AetherQuant Telegram &amp; Chat Agent Connected!</b>\n\n💬 Send any trading question directly (e.g. <i>"Analyze XAUUSD 15m"</i> or <i>"Scan watchlist"</i>), or use commands:\n/status /balance /positions /pnl /trades /analysis /risk /ask /clear /pause /resume /report /help`
    );
  }
}
