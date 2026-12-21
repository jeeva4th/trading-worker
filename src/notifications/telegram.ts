import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { TradeIndication } from '../intelligence/tradeIndicationEngine';
import { PerformanceAnalyticsEngine, PerformanceReport } from '../analytics/performanceEngine';
import { RiskConfig } from '../engine/riskManager';
import { Position, RiskStateSnapshot, SetupDiagnostics, StrategySettings, TelegramConfig, TradeRecord } from '../types';
import { TokenRiskReport } from '../dex';
import { writeJsonAtomic } from '../utils/logger';
import {
  AuditLog,
  BOT_COMMANDS,
  ConfirmationStore,
  RateLimiter,
  confirmKeyboard,
  footerKeyboard,
  friendlyError,
  mainMenuKeyboard,
  parseAlertArgs,
  sanitizeForLog,
  validateSetting
} from './telegramControl';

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

export interface TelegramSettingValidation {
  ok: boolean;
  error?: string;
  key?: string;
  value?: unknown;
  oldValue?: unknown;
  riskRaising?: boolean;
  label?: string;
}

/** Full mobile-control surface implemented by server.ts over the SAME
 * paper/risk/settings paths as the dashboard API. All replies are
 * pre-formatted HTML with escaped user/market strings. */
export interface TelegramControl {
  health: () => Promise<string>;
  parity: (symbol?: string) => Promise<string>;
  feed: () => Promise<string>;
  logs: (n?: number) => string;
  rules: () => string;
  version: () => string;
  kill: () => unknown;
  resetBreakers: () => unknown;
  flatten: () => Promise<string>;
  closePosition: (symbol: string) => Promise<string>;
  pending: () => string;
  cancelPending: (id?: string) => string;
  price: (symbol: string) => Promise<string>;
  scan: () => Promise<string>;
  grade: (symbol: string, timeframe?: string) => Promise<string>;
  analysis: (symbol: string, timeframe?: string) => Promise<string>;
  council: (symbol: string, timeframe?: string) => Promise<string>;
  watchlist: () => string;
  addWatch: (symbol: string) => string;
  removeWatch: (symbol: string) => string;
  expectancy: () => string;
  shadow: (n?: number) => string;
  backtest: (symbol: string, timeframe?: string, strategy?: string) => Promise<string>;
  settings: () => string;
  validateSetting: (key: string, value: string) => TelegramSettingValidation;
  applySetting: (key: string, value: unknown) => string;
  strategy: () => string;
  setStrategy: (id: string) => string;
  addAlert: (symbol: string, direction: 'above' | 'below', price: number, chatId: string) => string;
  listAlerts: (chatId: string) => string;
  deleteAlert: (id: string, chatId: string) => string;
}

export interface TelegramReply {
  text: string;
  replyMarkup?: unknown;
}

export interface TelegramCommandContext {
  control?: TelegramControl;
  getState: () => {
    running: boolean;
    paused?: boolean;
    symbol: string;
    timeframe: string;
    strategyName: string;
    strategyId?: string;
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
    watchlist?: string[];
    settings?: StrategySettings;
    logs?: Array<{ timestamp: number; level: string; message: string }>;
    pendingLimitOrders?: unknown[];
    lastTickAt?: number | null;
    priceBySymbol?: Record<string, number>;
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
  private dataDir: string;
  private confirmations = new ConfirmationStore();
  private rateLimiter = new RateLimiter(60, 60_000);
  private denialLimiter = new RateLimiter(3, 60_000);
  private lastRegisterAttemptAt = 0;
  private auditLog: AuditLog;
  private backtestInFlight: Promise<void> | null = null;
  private commandsRegistered = false;

  constructor(dataDir = path.join(process.cwd(), 'data')) {
    this.dataDir = dataDir;
    this.configPath = path.join(dataDir, 'telegram_config.json');
    this.pollStatePath = path.join(dataDir, '.tg_poll_state.json');
    this.dedupStatePath = path.join(dataDir, '.tg_dedup.json');
    this.auditLog = new AuditLog(path.join(dataDir, 'telegram_audit.jsonl'));
    this.config = this.loadConfig();
    this.loadPollState();
  }

  /** Authorized = configured chat, allowlisted chat, and (if user
   * allowlist set) allowlisted sender. Unknown chats get nothing. */
  isAuthorizedChat(chatId: string, userId?: string): boolean {
    const chat = String(chatId || '').trim();
    if (!chat) return false;
    const allowedChats = new Set<string>([
      ...(this.config.chatId && !isInvalidBotUsernameChatId(this.config.chatId) ? [String(this.config.chatId)] : []),
      ...(this.config.allowedChatIds || []).map(String),
      ...String(process.env.TELEGRAM_ALLOWED_CHAT_IDS || '').split(',').map(s => s.trim()).filter(Boolean)
    ]);
    if (!allowedChats.has(chat)) return false;
    const allowedUsers = new Set<string>([
      ...(this.config.allowedUserIds || []).map(String),
      ...String(process.env.TELEGRAM_ALLOWED_USER_IDS || '').split(',').map(s => s.trim()).filter(Boolean)
    ]);
    if (allowedUsers.size > 0 && (userId === undefined || !allowedUsers.has(String(userId)))) return false;
    return true;
  }

  private pairingAllowed(): boolean {
    return process.env.TELEGRAM_ALLOW_PAIRING === 'true';
  }

  private audit(chatId: string, userId: string | undefined, command: string, result: string, detail?: string): void {
    try {
      this.auditLog.record({ chatId, userId, command: sanitizeForLog(command), result, detail: detail ? sanitizeForLog(detail) : undefined });
    } catch { /* audit must never break control */ }
  }

  async waitForBacktest(): Promise<void> {
    if (this.backtestInFlight) await this.backtestInFlight.catch(() => undefined);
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
      const nextToken = partial.botToken.trim();
      if (nextToken !== this.config.botToken) {
        // New bot: re-register commands, don't inherit old bot's update offset.
        this.commandsRegistered = false;
        this.lastUpdateId = 0;
        this.processedUpdateIds.clear();
      }
      this.config.botToken = nextToken;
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

    if (this.config.enabled === false || this.config.pollingEnabled === false) {
      this.stopCommandPolling();
    } else if (this.pollContext && this.config.botToken) {
      this.startCommandPolling(this.pollContext);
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
    }
    const res = await this.sendChunkedMessage(html, this.config.chatId);
    if (res.ok && dedupKey) {
      this.lastAlertByKey.set(dedupKey, Date.now());
    }
    return res;
  }

  getLastSentAt(): number {
    return this.lastSentAt;
  }

  /** Send HTML to a specific chat (price alerts), bypassing alert dedup. */
  async sendHtmlToChat(chatId: string, html: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.config.enabled) return { ok: false, error: 'Telegram is disabled.' };
    return this.sendChunkedMessage(html, chatId, footerKeyboard(), { bypassDedup: true });
  }

  async sendRawMessage(text: string, targetChatId?: string, replyMarkup?: unknown, opts?: { bypassDedup?: boolean }): Promise<{ ok: boolean; error?: string }> {
    if (!this.config.enabled) return { ok: false, error: 'Telegram is disabled.' };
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

    const dedupKey = `${chatId}:${replyMarkup ? 'kb:' : ''}${text.replace(/\s+/g, ' ').trim()}`;
    const now = Date.now();
    // Direct command replies must never be silently deduped (re-tapping
    // Status / a repeated denial would look like a dead bot). Dedup only
    // guards unsolicited alerts.
    if (!opts?.bypassDedup) {
      const prevSent = this.recentMessageHashes.get(dedupKey);
      if (prevSent && now - prevSent < 45_000) {
        return { ok: true };
      }
      if (this.isCrossProcessDuplicate(dedupKey, now, 30_000)) {
        return { ok: true };
      }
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
            ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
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
      const sentNow = Date.now();
      this.recentMessageHashes.set(dedupKey, sentNow);
      if (this.recentMessageHashes.size > 100) {
        for (const [k, ts] of this.recentMessageHashes.entries()) {
          if (sentNow - ts >= 45_000) this.recentMessageHashes.delete(k);
        }
      }
      this.recordCrossProcessSent(dedupKey, sentNow, 30_000);
      this.lastError = null;
      this.lastSentAt = sentNow;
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

  private async sendChunkedMessage(html: string, chatId: string, replyMarkup?: unknown, opts?: { bypassDedup?: boolean }): Promise<{ ok: boolean; error?: string }> {
    const chunks = splitTelegramHtmlChunks(html, 3900);
    if (chunks.length === 0) return { ok: true };
    let lastRes: { ok: boolean; error?: string } = { ok: true };
    for (let i = 0; i < chunks.length; i++) {
      lastRes = await this.sendRawMessage(chunks[i], chatId, i === chunks.length - 1 ? replyMarkup : undefined, opts);
      if (!lastRes.ok) return lastRes;
    }
    return lastRes;
  }

  async registerBotCommands(): Promise<{ ok: boolean; error?: string }> {
    if (!this.config.botToken) return { ok: false, error: 'Telegram Bot Token is not configured.' };
    try {
      const res = await fetch(`https://api.telegram.org/bot${this.config.botToken}/setMyCommands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ commands: BOT_COMMANDS })
      });
      const json = (await res.json()) as { ok?: boolean; description?: string };
      if (!res.ok || !json.ok) return { ok: false, error: json.description || `Telegram HTTP ${res.status}` };
      this.commandsRegistered = true;
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Network error registering commands' };
    }
  }

  private async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    if (!this.config.botToken || !callbackQueryId) return;
    try {
      await fetch(`https://api.telegram.org/bot${this.config.botToken}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(5_000),
        body: JSON.stringify({ callback_query_id: callbackQueryId, ...(text ? { text: text.slice(0, 200) } : {}) })
      });
    } catch { /* non-critical */ }
  }

  private async editMessageText(chatId: string, messageId: number, html: string, replyMarkup?: unknown): Promise<boolean> {
    if (!this.config.botToken || !chatId || !messageId) return false;
    try {
      const res = await fetch(`https://api.telegram.org/bot${this.config.botToken}/editMessageText`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({
          chat_id: chatId,
          message_id: messageId,
          text: html.slice(0, 3900),
          parse_mode: 'HTML',
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
          disable_web_page_preview: true
        })
      });
      const json = (await res.json()) as { ok?: boolean };
      return Boolean(res.ok && json.ok);
    } catch {
      return false;
    }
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
      return `⚠️ <b>Chat Agent unavailable:</b> ${escapeTelegramHtml(friendlyError(err))}. Try /status or /scan.`;
    }
  }

  private helpText(): string {
    return [
      `🤖 <b>AetherQuant — full mobile control</b> (paper mode)`,
      ``,
      `<b>Status</b> /menu /status /health /parity [SYM] /feed /logs [n] /rules /version`,
      `<b>Control</b> /pause /resume /kill /resetbreakers /flatten /close SYM /closeall /pending /cancelpending [id|all]`,
      `<b>Portfolio</b> /positions /pnl /trades [n] /balance /report [daily|weekly]`,
      `<b>Market</b> /price SYM /scan /grade SYM [tf] /analysis SYM [tf] /council SYM /watchlist /addwatch SYM /removewatch SYM /premarket /predict`,
      `<b>Quant</b> /expectancy /shadow [n] /backtest SYM [tf] [strategy]`,
      `<b>Settings</b> /settings /set &lt;key&gt; &lt;value&gt; /strategy [set &lt;id&gt;]`,
      `<b>Alerts</b> /alert SYM above|below PRICE /alerts /delalert ID`,
      `<b>Chat</b> /ask &lt;question&gt; or type freely · /clear`,
      ``,
      `Destructive actions ask for button confirmation. Live trading can never be enabled from Telegram.`
    ].join('\n');
  }

  private confirmReply(
    chatId: string,
    type: string,
    label: string,
    payload: Record<string, string> = {},
    userId?: string
  ): TelegramReply {
    const token = this.confirmations.create(chatId, { type, label, payload }, 120_000, Date.now(), userId);
    return {
            text: `⚠️ <b>Confirm:</b> ${escapeTelegramHtml(label)}\nTap ✅ Confirm within 2 minutes.\n<i>Buttons not working? Send</i> <code>/confirm ${token}</code>`,
      replyMarkup: confirmKeyboard(token)
    };
  }

  private async executeConfirmed(
    action: { type: string; label: string; payload?: Record<string, string> },
    ctx: TelegramCommandContext,
    chatId: string
  ): Promise<string> {
    const c = ctx.control;
    const p = action.payload || {};
    try {
      switch (action.type) {
        case 'kill': {
          if (!c) { ctx.pauseBot(); return `⏸️ <b>Paused</b> (kill switch not attached in this context). Entries blocked until /resume.`; }
          const killRes = c.kill();
          return typeof killRes === 'string' && killRes
            ? killRes
            : `🛑 <b>Kill switch ACTIVE.</b> New entries blocked. Open positions are NOT flattened — they run to SL/TP under monitoring. Pending retest limits are frozen. Use /flatten to close positions, /resetbreakers to clear.`;
        }
        case 'resetbreakers': {
          if (!c) return `⚠️ Control surface not attached; reset breakers from the dashboard.`;
          const resetRes = c.resetBreakers();
          return typeof resetRes === 'string' && resetRes
            ? resetRes
            : `✅ <b>Circuit breakers cleared.</b> Entries re-enabled (daily trade count is not reset).`;
        }
        case 'flatten':
        case 'closeall':
          if (!c) return `⚠️ Control surface not attached; flatten from the dashboard.`;
          return await c.flatten();
        case 'close':
          if (!c) return `⚠️ Control surface not attached; close from the dashboard.`;
          return await c.closePosition(p.symbol || '');
        case 'cancelpending':
          if (!c) return `⚠️ Control surface not attached.`;
          return c.cancelPending(p.id || 'all');
        case 'set':
          if (!c) return `⚠️ Control surface not attached; settings unchanged.`;
          return c.applySetting(p.key || '', JSON.parse(p.valueJson || 'null'));
        default:
          return `⚠️ Unknown confirmed action.`;
      }
    } catch (err: any) {
      return `⚠️ <b>Action failed:</b> ${escapeTelegramHtml(friendlyError(err))}. Nothing changed.`;
    }
  }

  async handleCommandText(rawText: string, ctx: TelegramCommandContext, chatId = this.config.chatId): Promise<string> {
    const reply = await this.handleCommandRich(rawText, ctx, chatId);
    return reply.text;
  }

  /** Authorized-caller command handler. Auth/rate-limit/audit are enforced
   * in handleIncomingRich / handleCallbackQuery (the polling entry points). */
  async handleCommandRich(rawText: string, ctx: TelegramCommandContext, chatId = this.config.chatId, userId?: string): Promise<TelegramReply> {
    const trimmed = rawText.trim();
    const firstSpace = trimmed.search(/\s/);
    const cmdToken = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
    const argText = firstSpace === -1 ? '' : trimmed.slice(firstSpace).trim();
    const args = argText ? argText.split(/\s+/) : [];
    const cmd = cmdToken.split('@')[0].toLowerCase();
    const s = ctx.getState();
    const c = ctx.control;
    const noControl = `⚠️ Control surface not attached in this context. Use the dashboard for this action.`;
    const money = (v: number) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;

    switch (cmd) {
      case '/start': {
        await ctx.startBot();
        return {
          text: [
            `🚀 <b>AetherQuant Bot Started</b> (paper mode)`,
            `Pair: <b>${escapeTelegramHtml(s.symbol)}</b> (${escapeTelegramHtml(s.timeframe)}) · ${escapeTelegramHtml(s.strategyName)}`,
            `Equity: <code>$${s.equity.toFixed(2)}</code> · Positions: ${s.positions.length}`,
            `Use the buttons or /help. Type any question to chat.`
          ].join('\n'),
          replyMarkup: mainMenuKeyboard()
        };
      }
      case '/menu':
        return { text: `🎛️ <b>AetherQuant Menu</b> — paper mode, grade ${escapeTelegramHtml(String(s.settings?.gradeMode ?? 'a-and-aplus'))}`, replyMarkup: mainMenuKeyboard() };
      case '/dashboard':
      case '/panel': {
        let secret = (process.env.DASHBOARD_ACCESS_SECRET || '').trim();
        if (!secret) {
          const secretPath = path.join(this.dataDir, '.tg_dashboard_secret');
          if (fs.existsSync(secretPath)) secret = fs.readFileSync(secretPath, 'utf-8').trim();
        }
        if (!secret) {
          return { text: `⚠️ Dashboard access secret is not initialized yet.` };
        }
        const exp = Math.floor(Date.now() / 1000) + 43200;
        const uid = String(chatId || this.config.chatId || 'owner').replace(/[^a-zA-Z0-9_-]/g, '');
        const sig = crypto.createHmac('sha256', secret).update(`${exp}.${uid}`).digest('hex');
        const publicDomain = (process.env.RAILWAY_PUBLIC_DOMAIN || '').trim();
        const baseUrl = (
          process.env.PUBLIC_URL ||
          (publicDomain ? `https://${publicDomain}` : '') ||
          process.env.RENDER_EXTERNAL_URL ||
          `http://127.0.0.1:${process.env.PORT || 5556}`
        ).replace(/\/+$/, '');
        const authUrl = `${baseUrl}/?tg_auth=${encodeURIComponent(`${exp}.${uid}.${sig}`)}`;
        return {
          text: `🖥️ <b>AetherQuant Dashboard (12h access)</b>\n<a href="${escapeTelegramHtml(authUrl)}">Open Dashboard</a>\n\n<code>${escapeTelegramHtml(authUrl)}</code>`
        };
      }
      case '/help':
        return { text: this.helpText(), replyMarkup: mainMenuKeyboard() };
      case '/ask':
      case '/chat': {
        if (!argText) return { text: `💬 Ask anything after <code>${cmd}</code>, e.g. <code>/ask Analyze XAUUSD 15m</code>` };
        return { text: await this.askViaChatAgent(argText, chatId, ctx) };
      }
      case '/clear':
      case '/reset_chat':
        ctx.clearChatHistory?.(chatId);
        return { text: `🧹 <b>Chat Agent memory cleared.</b>` };
      case '/pause':
        ctx.pauseBot();
        return { text: `⏸️ <b>Trading PAUSED.</b> Existing positions continue to be monitored for SL/TP. /resume to restart entries.` };
      case '/resume':
        ctx.resumeBot();
        return { text: s.circuitBreakerTriggered
          ? `▶️ Pause cleared, but <b>circuit breaker/kill switch is still active</b> — entries remain blocked until /resetbreakers.`
          : `▶️ <b>Trading RESUMED.</b> Autonomous scanning active.` };
      case '/kill':
        return this.confirmReply(chatId, 'kill', 'Activate kill switch? Entries block; positions run to SL/TP (not flattened).', {}, userId);
      case '/resetbreakers':
      case '/resetbreaker':
        return this.confirmReply(chatId, 'resetbreakers', 'Reset circuit breakers? Clears kill/loss lockouts, rebases the daily-loss baseline to current equity, and unpauses entries.', {}, userId);
      case '/flatten':
        return this.confirmReply(chatId, 'flatten', `Flatten ALL ${s.positions.length} open position(s) at market (paper) and cancel pending limits?`, {}, userId);
      case '/closeall':
        return this.confirmReply(chatId, 'closeall', `Close ALL ${s.positions.length} open position(s) at market (paper) and cancel pending limits?`, {}, userId);
      case '/close': {
        if (!args[0]) return { text: `Usage: <code>/close SYMBOL</code> e.g. <code>/close BTC/USDT</code>` };
        return this.confirmReply(chatId, 'close', `Close ${args[0].toUpperCase()} position at market (paper)?`, { symbol: args[0] }, userId);
      }
      case '/pending':
        return { text: c ? c.pending() : `⏳ Pending retest limits: ${(s.pendingLimitOrders || []).length}` };
      case '/cancelpending':
        if (!args[0]) {
          return { text: `${c ? c.pending() : `⏳ Pending retest limits: ${(s.pendingLimitOrders || []).length}`}\nCancel one: <code>/cancelpending &lt;#|symbol|all&gt;</code>` };
        }
        return this.confirmReply(chatId, 'cancelpending', `Cancel pending retest limit order(s): ${args[0]}?`, { id: args[0] }, userId);
      case '/confirm': {
        const action = this.confirmations.consume(args[0] || '', chatId, Date.now(), userId);
        if (!action) return { text: `⛔ Confirmation invalid, expired, already used, or for another chat. Nothing was executed.` };
        return { text: await this.executeConfirmed(action, ctx, chatId) };
      }
      case '/cancel': {
        const action = this.confirmations.consume(args[0] || '', chatId, Date.now(), userId);
        return { text: action ? `↩️ Cancelled: ${escapeTelegramHtml(action.label)}` : `⛔ Nothing to cancel (invalid/expired token).` };
      }
      case '/status': {
        const statusStr = s.circuitBreakerTriggered ? '🛑 CIRCUIT BREAKER / KILL LOCKED'
          : s.paused ? '⏸️ PAUSED' : s.running ? '🟢 RUNNING' : '⚪ STOPPED';
        const r = s.riskState;
        return { text: [
          `📡 <b>Status:</b> ${statusStr} · Mode: <b>PAPER</b>`,
          `<b>Chart:</b> ${escapeTelegramHtml(s.symbol)} (${escapeTelegramHtml(s.timeframe)}) @ $${Number(s.lastPrice || 0).toFixed(2)}`,
          `<b>Strategy:</b> ${escapeTelegramHtml(s.strategyName)} · Grade mode: <b>${escapeTelegramHtml(String(s.settings?.gradeMode ?? 'a-and-aplus'))}</b>`,
          `<b>Equity:</b> <code>$${s.equity.toFixed(2)}</code> · Positions: ${s.positions.length} · Pending: ${(s.pendingLimitOrders || []).length}`,
          r ? `<b>Daily PnL:</b> ${money(r.dailyPnl)} (${r.dailyPnlPercent.toFixed(2)}%) · Trades today: ${r.dailyTradesCount}` : '',
          `<b>Regime:</b> ${escapeTelegramHtml(s.lastMarketRegime?.summary || 'Scanning...')}`,
          `<b>Last signal:</b> ${s.lastSignal ? `${escapeTelegramHtml(s.lastSignal.type)} — ${escapeTelegramHtml(s.lastSignal.reason)}` : 'None'}`
        ].filter(Boolean).join('\n'), replyMarkup: mainMenuKeyboard() };
      }
      case '/health':
        return { text: c ? await c.health() : noControl };
      case '/parity':
        return { text: c ? await c.parity(args[0]) : noControl };
      case '/feed':
        return { text: c ? await c.feed() : noControl };
      case '/logs': {
        const n = Math.min(50, Math.max(1, parseInt(args[0] || '15', 10) || 15));
        if (c) return { text: c.logs(n) };
        const lines = (s.logs || []).slice(0, n).map(l =>
          `<code>${new Date(l.timestamp).toISOString().slice(11, 19)}</code> ${escapeTelegramHtml(l.level)} ${escapeTelegramHtml(sanitizeForLog(l.message))}`);
        return { text: lines.length ? [`🧾 <b>Logs</b>`, ...lines].join('\n') : `🧾 No logs yet.` };
      }
      case '/rules':
        return { text: c ? c.rules() : `📏 A+/A only (B/C shadow) · risk ≤0.5% default · min 1:2 R:R · never average a loser · never widen SL · max 3 graded trades/day · paper first (Phase 12). Full text: TRADING_RULES.md` };
      case '/version':
        return { text: c ? c.version() : `AetherQuant (paper) — version unavailable in this context.` };
      case '/balance': {
        const r = s.riskState;
        return { text: [
          `💼 <b>Balance &amp; Equity</b> (paper)`,
          `<b>Equity:</b> <code>$${s.equity.toFixed(2)}</code> · <b>Cash:</b> <code>$${s.cashBalance.toFixed(2)}</code> · <b>Initial:</b> <code>$${s.initialBalance.toFixed(2)}</code>`,
          r ? `<b>Daily P&amp;L:</b> ${money(r.dailyPnl)} (${r.dailyPnlPercent.toFixed(2)}%)` : ''
        ].filter(Boolean).join('\n') };
      }
      case '/positions': {
        if (s.positions.length === 0) return { text: `📭 <b>No active positions.</b>` };
        const lines = s.positions.map(p => {
          const side = p.side || 'LONG';
          const mark = s.priceBySymbol?.[p.symbol] ?? (p.symbol === s.symbol ? s.lastPrice : undefined);
          const riskDist = p.initialRisk && p.initialRisk > 0 ? p.initialRisk
            : p.stopLoss ? Math.abs(p.entryPrice - p.stopLoss) : 0;
          const rNow = mark !== undefined && riskDist > 0
            ? ((side === 'LONG' ? mark - p.entryPrice : p.entryPrice - mark) / riskDist) : null;
          return [
            `• <b>${side} ${escapeTelegramHtml(p.symbol)}</b>${p.grade ? ` [${p.grade}]` : ''} qty ${p.amount.toFixed(4)}`,
            `  entry <code>${p.entryPrice.toFixed(4)}</code>${mark !== undefined ? ` mark <code>${mark.toFixed(4)}</code>` : ''} SL <code>${p.stopLoss?.toFixed(4) ?? 'N/A'}</code> TP <code>${p.takeProfit?.toFixed(4) ?? 'N/A'}</code>`,
            `  ${rNow !== null ? `R now <b>${rNow >= 0 ? '+' : ''}${rNow.toFixed(2)}R</b> · ` : ''}MFE ${p.mfeR !== undefined ? p.mfeR.toFixed(2) + 'R' : '—'} MAE ${p.maeR !== undefined ? p.maeR.toFixed(2) + 'R' : '—'}`
          ].join('\n');
        });
        return { text: [`📌 <b>Active Positions (${s.positions.length})</b>`, ...lines, `Close: <code>/close SYMBOL</code>`].join('\n') };
      }
      case '/pnl': {
        const now = Date.now();
        const sum = (from: number) => {
          const ts = s.trades.filter(t => t.exitTime >= from);
          return { pnl: ts.reduce((a, t) => a + t.pnl, 0), fees: ts.reduce((a, t) => a + (t.feesPaid || 0), 0), n: ts.length };
        };
        const day = sum(now - 24 * 3600_000);
        const week = sum(now - 7 * 24 * 3600_000);
        const totalFees = s.trades.reduce((a, t) => a + (t.feesPaid || 0), 0);
        return { text: [
          `📊 <b>PnL</b> (paper)`,
          `<b>24h:</b> ${money(day.pnl)} (${day.n} trades, fees $${day.fees.toFixed(2)})`,
          `<b>7d:</b> ${money(week.pnl)} (${week.n} trades, fees $${week.fees.toFixed(2)})`,
          `<b>Realized total:</b> ${money(s.realizedPnl)} · <b>Unrealized:</b> ${money(s.unrealizedPnl)} · <b>Fees total:</b> $${totalFees.toFixed(2)}`,
          `<b>Win rate:</b> ${s.winRate.toFixed(1)}% (${s.trades.length} trades)`
        ].join('\n') };
      }
      case '/trades': {
        const n = Math.min(20, Math.max(1, parseInt(args[0] || '6', 10) || 6));
        if (s.trades.length === 0) return { text: `📜 <b>No closed trades yet.</b>` };
        const recent = s.trades.slice(0, n).map(t =>
          `• ${escapeTelegramHtml(t.type)} <b>${escapeTelegramHtml(t.symbol || s.symbol)}</b>${t.grade ? ` [${t.grade}]` : ''}: ${t.pnl >= 0 ? '✅ +' : '❌ '}$${t.pnl.toFixed(2)} (${t.pnlPercent.toFixed(2)}%${t.rMultiple !== undefined ? `, ${t.rMultiple.toFixed(2)}R` : ''}) · <i>${escapeTelegramHtml(t.exitReason)}</i>`);
        return { text: [`📜 <b>Recent Trades</b>`, ...recent].join('\n') };
      }
      case '/report': {
        const period = (args[0] || '').toLowerCase();
        if (period && !['daily', 'weekly', 'all'].includes(period)) {
          return { text: `Usage: <code>/report [daily|weekly|all]</code>` };
        }
        const from = period === 'daily' ? Date.now() - 24 * 3600_000
          : period === 'weekly' ? Date.now() - 7 * 24 * 3600_000 : 0;
        const trades = from ? s.trades.filter(t => t.exitTime >= from) : s.trades;
        const rep = PerformanceAnalyticsEngine.analyze(trades, s.initialBalance);
        return { text: `${period ? `🗓️ <b>${escapeTelegramHtml(period)}</b>\n` : ''}${this.formatPerformanceReport(rep)}` };
      }
      case '/risk': {
        const cfg = s.riskConfig;
        const st = s.riskState;
        return { text: [
          `🛡️ <b>Risk Parameters &amp; Guard State</b>`,
          cfg ? `• Risk/Trade: <b>${cfg.riskPerTradePercent}%</b> | Min R:R: <b>1:${cfg.minRiskRewardRatio}</b>` : '',
          cfg ? `• Max Daily Loss: <b>${cfg.maxDailyLossPercent}%</b> | Max Daily Trades: <b>${cfg.maxDailyTrades}</b>` : '',
          cfg ? `• Max Consec. Losses: <b>${cfg.maxConsecutiveLosses}</b> | Cooldown: <b>${cfg.lossCooldownMinutes}m</b>` : '',
          st ? `• Today Trades: ${st.dailyTradesCount} | Consec Losses: ${st.consecutiveLosses} | Heat: ${st.portfolioHeatPercent}%` : '',
          st ? `• Kill Switch: ${st.emergencyShutdown ? '🚨 ACTIVE' : '✅ CLEAR'}` : ''
        ].filter(Boolean).join('\n') };
      }
      case '/price':
        return { text: c ? await c.price(args[0] || s.symbol) : noControl };
      case '/scan':
        return { text: c ? await c.scan() : noControl };
      case '/grade':
        return { text: c ? await c.grade(args[0] || s.symbol, args[1]) : noControl };
      case '/analysis': {
        if (args[0] && c) return { text: await c.analysis(args[0], args[1]) };
        if (ctx.getAnalystSummary) return { text: await ctx.getAnalystSummary() };
        return { text: `🧠 <b>Market Analysis (${escapeTelegramHtml(s.symbol)})</b>\n<b>Regime:</b> ${escapeTelegramHtml(s.lastMarketRegime?.summary || 'Unknown')}` };
      }
      case '/council':
        return { text: c ? await c.council(args[0] || s.symbol, args[1]) : noControl };
      case '/watchlist':
        return { text: c ? c.watchlist() : `👀 Watchlist: ${(s.watchlist || []).map(x => escapeTelegramHtml(x)).join(', ') || 'empty'}` };
      case '/addwatch':
        if (!args[0]) return { text: `Usage: <code>/addwatch SYMBOL</code>` };
        return { text: c ? c.addWatch(args[0]) : noControl };
      case '/removewatch':
        if (!args[0]) return { text: `Usage: <code>/removewatch SYMBOL</code>` };
        return { text: c ? c.removeWatch(args[0]) : noControl };
      case '/predict':
        return { text: ctx.getPredictionsSummary
          ? await ctx.getPredictionsSummary(argText || undefined)
          : '🔮 Prediction engine is not attached. (Heuristic model output, not a guarantee.)' };
      case '/premarket':
        return { text: ctx.getPreMarketSummary ? await ctx.getPreMarketSummary() : '🔔 Pre-market scheduler is not attached.' };
      case '/expectancy':
        return { text: c ? c.expectancy() : noControl };
      case '/shadow': {
        const n = Math.min(30, Math.max(1, parseInt(args[0] || '10', 10) || 10));
        return { text: c ? c.shadow(n) : noControl };
      }
      case '/backtest': {
        if (!c) return { text: noControl };
        if (this.backtestInFlight) return { text: `⏳ A backtest is already running (concurrency = 1). Wait for its result.` };
        const symbol = args[0] || s.symbol;
        const tf = args[1] || '1h';
        const strategy = args[2];
        this.backtestInFlight = (async () => {
          try {
            const result = await c.backtest(symbol, tf, strategy);
            await this.sendChunkedMessage(result, chatId, footerKeyboard(), { bypassDedup: true });
            this.audit(chatId, undefined, '/backtest', 'completed', `${symbol} ${tf}`);
          } catch (err: any) {
            await this.sendChunkedMessage(`⚠️ Backtest failed: ${escapeTelegramHtml(friendlyError(err))}. Nothing changed.`, chatId, footerKeyboard(), { bypassDedup: true }).catch(() => undefined);
          } finally {
            this.backtestInFlight = null;
          }
        })();
        return { text: `⏳ <b>Backtest started:</b> ${escapeTelegramHtml(symbol)} ${escapeTelegramHtml(tf)}${strategy ? ` · ${escapeTelegramHtml(strategy)}` : ''} (max 500 bars, paper simulation). Result will arrive here; bot stays responsive.` };
      }
      case '/settings':
        return { text: c ? c.settings() : `⚙️ Settings: <code>${escapeTelegramHtml(JSON.stringify(s.settings || {}))}</code>` };
      case '/set': {
        if (args.length < 2) return { text: `Usage: <code>/set &lt;key&gt; &lt;value&gt;</code> e.g. <code>/set gradeMode aplus-only</code> <code>/set riskPercent 0.5</code>\nSee /settings for whitelist + clamps.` };
        const validation: TelegramSettingValidation = c
          ? c.validateSetting(args[0], args[1])
          : validateSetting(args[0], args[1], (s.settings || {}) as Record<string, unknown>);
        if (!validation.ok || !validation.key) {
          return { text: `⛔ ${escapeTelegramHtml(validation.error || 'Invalid setting.')}` };
        }
        if (!c) return { text: noControl };
        const label = `${validation.label || validation.key}: ${String(validation.oldValue)} → ${String(validation.value)}`;
        if (validation.riskRaising) {
          return this.confirmReply(chatId, 'set', `Risk-raising setting change — ${label}?`, {
            key: validation.key,
            valueJson: JSON.stringify(validation.value)
          }, userId);
        }
        return { text: c.applySetting(validation.key, validation.value) };
      }
      case '/setstrategy': {
        if (!c) return { text: noControl };
        if (!args[0]) return { text: `Usage: <code>/strategy set &lt;id&gt;</code> — see /strategy for ids.` };
        return { text: c.setStrategy(args[0]) };
      }
      case '/strategy': {
        if (!c) return { text: noControl };
        if ((args[0] || '').toLowerCase() === 'set') {
          if (!args[1]) return { text: `Usage: <code>/strategy set &lt;id&gt;</code> — see /strategy for ids.` };
          return { text: c.setStrategy(args[1]) };
        }
        return { text: c.strategy() };
      }
      case '/alert': {
        const parsed = parseAlertArgs(args);
        if ('error' in parsed) return { text: `⛔ ${escapeTelegramHtml(parsed.error)}\nUsage: <code>/alert BTC above 100000</code>` };
        return { text: c ? c.addAlert(parsed.symbol, parsed.direction, parsed.price, chatId) : noControl };
      }
      case '/alerts':
        return { text: c ? c.listAlerts(chatId) : noControl };
      case '/delalert':
        if (!args[0]) return { text: `Usage: <code>/delalert ID</code> — see /alerts.` };
        return { text: c ? c.deleteAlert(args[0], chatId) : noControl };
      default:
        return {
          text: `ℹ️ Unknown command <code>${escapeTelegramHtml(cmd)}</code>. Pick from the menu or /help — or type a question for the AI chat.`,
          replyMarkup: mainMenuKeyboard()
        };
    }
  }

  async handleIncomingText(rawText: string, chatId: string, ctx: TelegramCommandContext, userId?: string): Promise<string> {
    const reply = await this.handleIncomingRich(rawText, chatId, ctx, userId);
    return reply.text;
  }

  /** Polling entry point: allowlist + rate limit + audit enforced here. */
  async handleIncomingRich(rawText: string, chatId: string, ctx: TelegramCommandContext, userId?: string): Promise<TelegramReply> {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return { text: '' };
    const cmdLabel = trimmed.startsWith('/') ? trimmed.split(/\s+/)[0].split('@')[0].toLowerCase() : '(chat)';
    if (!this.config.enabled) {
      return { text: `⛔ <b>Telegram control is disabled</b> on the server.` };
    }
    if (!this.isAuthorizedChat(chatId, userId)) {
      // Flood guard: strangers get at most a few denial replies/minute,
      // then silence (no audit-file or egress DoS).
      if (!this.denialLimiter.check(chatId).allowed) return { text: '' };
      this.audit(chatId, userId, cmdLabel, 'denied-unauthorized');
      return { text: `⛔ <b>Not authorized.</b> This bot only accepts commands from its paired chat.` };
    }
    const rate = this.rateLimiter.check(chatId);
    if (!rate.allowed) {
      this.audit(chatId, userId, cmdLabel, 'rate-limited');
      return { text: `⏳ Rate limited — try again in ${Math.ceil(rate.retryAfterMs / 1000)}s.` };
    }
    try {
      let reply: TelegramReply;
      if (trimmed.startsWith('/')) {
        const cmd = trimmed.split(/\s+/)[0].split('@')[0].toLowerCase();
        if (['/ask', '/chat', '/analysis', '/scan', '/grade', '/council', '/price', '/parity'].includes(cmd)) {
          await this.sendChatAction(chatId, 'typing');
        }
        reply = await this.handleCommandRich(trimmed, ctx, chatId, userId);
      } else if (ctx.askChatAgent) {
        await this.sendChatAction(chatId, 'typing');
        reply = { text: await this.askViaChatAgent(trimmed, chatId, ctx) };
      } else {
        reply = { text: this.helpText(), replyMarkup: mainMenuKeyboard() };
      }
      this.audit(chatId, userId, cmdLabel, 'ok', trimmed.startsWith('/') ? trimmed.slice(0, 200) : '(free-text chat)');
      if (reply.text && !reply.replyMarkup) reply = { ...reply, replyMarkup: footerKeyboard() };
      return reply;
    } catch (err: any) {
      this.audit(chatId, userId, cmdLabel, 'error', err?.message || 'error');
      return { text: `⚠️ <b>Command failed:</b> ${escapeTelegramHtml(friendlyError(err))}. Nothing changed — tap Menu to retry.`, replyMarkup: footerKeyboard() };
    }
  }

  /** Inline-button callback routing: same handlers, same auth/rate/audit. */
  async handleCallbackQuery(
    data: string,
    chatId: string,
    ctx: TelegramCommandContext,
    userId?: string
  ): Promise<TelegramReply & { answerText?: string }> {
    const payload = String(data || '');
    if (!this.config.enabled) return { text: '', answerText: 'Telegram control disabled' };
    if (!this.isAuthorizedChat(chatId, userId)) {
      if (!this.denialLimiter.check(chatId).allowed) return { text: '', answerText: undefined };
      this.audit(chatId, userId, '(callback)', 'denied-unauthorized', payload.slice(0, 80));
      return { text: '', answerText: 'Not authorized' };
    }
    const rate = this.rateLimiter.check(chatId);
    if (!rate.allowed) return { text: '', answerText: `Rate limited, retry in ${Math.ceil(rate.retryAfterMs / 1000)}s` };
    try {
      if (payload.startsWith('cmd:')) {
        const command = payload.slice(4);
        const reply = await this.handleCommandRich(command, ctx, chatId, userId);
        this.audit(chatId, userId, command, 'ok-callback');
        return {
          ...reply,
          ...(reply.text && !reply.replyMarkup ? { replyMarkup: footerKeyboard() } : {}),
          answerText: command
        };
      }
      if (payload.startsWith('confirm:')) {
        const token = payload.slice('confirm:'.length);
        const action = this.confirmations.consume(token, chatId, Date.now(), userId);
        if (!action) {
          this.audit(chatId, userId, '(confirm)', 'invalid-token');
          return { text: `⛔ Confirmation invalid, expired, already used, or for another chat. Nothing was executed.`, answerText: 'Invalid confirmation' };
        }
        const text = await this.executeConfirmed(action, ctx, chatId);
        this.audit(chatId, userId, `(confirm:${action.type})`, 'executed', action.label);
        return { text, answerText: 'Confirmed' };
      }
      if (payload.startsWith('cancel:')) {
        const token = payload.slice('cancel:'.length);
        const action = this.confirmations.consume(token, chatId, Date.now(), userId);
        this.audit(chatId, userId, '(cancel)', action ? 'cancelled' : 'invalid-token');
        return {
          text: action ? `↩️ Cancelled: ${escapeTelegramHtml(action.label)}` : `⛔ Nothing to cancel (invalid/expired token).`,
          answerText: 'Cancelled'
        };
      }
      return { text: '', answerText: 'Unknown button' };
    } catch (err: any) {
      this.audit(chatId, userId, '(callback)', 'error', err?.message || 'error');
      return { text: `⚠️ <b>Action failed:</b> ${escapeTelegramHtml(friendlyError(err))}. Nothing changed.`, replyMarkup: footerKeyboard(), answerText: 'Failed' };
    }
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

  startCommandPolling(ctx: TelegramCommandContext, intervalMs = 1000): void {
    this.pollContext = ctx;
    if (this.pollTimer || this.config.pollingEnabled === false) return;
    if (!this.config.botToken || !this.config.enabled) return;
    if (!this.commandsRegistered) {
      this.lastRegisterAttemptAt = Date.now();
      void this.registerBotCommands().catch(() => undefined);
    }

    this.pollTimer = setInterval(async () => {
      if (this.isPolling || !this.config.botToken || !this.config.enabled) return;
      if (!this.commandsRegistered && Date.now() - this.lastRegisterAttemptAt > 60_000) {
        this.lastRegisterAttemptAt = Date.now();
        void this.registerBotCommands().catch(() => undefined);
      }
      this.isPolling = true;
      try {
        const url = `https://api.telegram.org/bot${this.config.botToken}/getUpdates?offset=${this.lastUpdateId + 1}&timeout=20&allowed_updates=["message","callback_query"]`;
        const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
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
          // Inline-button callbacks
          if (upd.callback_query) {
            const cq = upd.callback_query;
            const cqChatId = cq.message?.chat?.id ? String(cq.message.chat.id) : '';
            const cqUserId = cq.from?.id ? String(cq.from.id) : undefined;
            if (!cqChatId || cq.from?.is_bot) continue;
            // Acknowledge the tap instantly; slow commands (scan/grade)
            // must not look frozen on mobile.
            await this.answerCallbackQuery(String(cq.id || ''), 'Working…');
            const reply = await this.handleCallbackQuery(String(cq.data || ''), cqChatId, ctx, cqUserId);
            if (reply.text) {
              const messageId = Number(cq.message?.message_id || 0);
              const edited = messageId > 0 && reply.text.length <= 3900
                ? await this.editMessageText(cqChatId, messageId, reply.text, reply.replyMarkup)
                : false;
              if (!edited) await this.sendChunkedMessage(reply.text, cqChatId, reply.replyMarkup, { bypassDedup: true });
            }
            continue;
          }

          const msg = upd.message || upd.edited_message;
          const chatId = msg?.chat?.id ? String(msg.chat.id) : '';
          const userId = msg?.from?.id ? String(msg.from.id) : undefined;
          const text = typeof msg?.text === 'string' ? msg.text : '';
          const isFromBot = Boolean(msg?.from?.is_bot);
          if (!chatId || isFromBot) continue;

          // Pairing the first chat is opt-in only (TELEGRAM_ALLOW_PAIRING=true);
          // otherwise an unpaired bot accepts no commands from anyone.
          if (this.isChatIdPendingPairing() && this.pairingAllowed() && msg?.chat?.type === 'private') {
            this.config.chatId = chatId;
            this.config.enabled = true;
            this.lastError = null;
            this.saveConfig();
            this.audit(chatId, userId, '(pairing)', 'paired');
            const welcomeHeader = `✅ <b>AetherQuant Telegram Linked!</b>\nYour Chat ID (<code>${chatId}</code>) is saved. Turn TELEGRAM_ALLOW_PAIRING off now.`;
            if (text.trim()) {
              const reply = await this.handleIncomingRich(text, chatId, ctx, userId);
              await this.sendChunkedMessage(`${welcomeHeader}\n\n${reply.text}`, chatId, reply.replyMarkup, { bypassDedup: true });
            } else {
              await this.sendRawMessage(`${welcomeHeader}\n\nUse /menu or /help.`, chatId, mainMenuKeyboard());
            }
            continue;
          }

          if (!text.trim()) continue;
          const reply = await this.handleIncomingRich(text, chatId, ctx, userId);
          if (reply.text) {
            await this.sendChunkedMessage(reply.text, chatId, reply.replyMarkup, { bypassDedup: true });
          }
        }
      } catch {
        // Ignore transient Telegram polling errors
      } finally {
        this.isPolling = false;
      }
    }, Math.max(250, intervalMs));
    this.pollTimer.unref?.();
  }

  async detectAndPairChatId(): Promise<{ ok: boolean; chatId?: string; botUsername?: string; error?: string }> {
    if (!this.config.botToken) {
      return { ok: false, error: 'Telegram Bot Token is not configured.' };
    }

    try {
      const meRes = await fetch(`https://api.telegram.org/bot${this.config.botToken}/getMe`, { signal: AbortSignal.timeout(10_000) });
      const meJson = (await meRes.json()) as { ok?: boolean; result?: { username?: string }; description?: string };
      if (!meRes.ok || !meJson.ok) {
        const err = meJson.description || `Invalid bot token (HTTP ${meRes.status})`;
        this.lastError = err;
        return { ok: false, error: err };
      }

      const botUsername = meJson.result?.username || '';
      if (!this.isChatIdPendingPairing()) {
        // Already paired: never let Auto-Detect steal control to a new chat.
        return { ok: true, chatId: this.config.chatId, botUsername };
      }
      const updRes = await fetch(
        `https://api.telegram.org/bot${this.config.botToken}/getUpdates?offset=${this.lastUpdateId + 1}&limit=20&timeout=0&allowed_updates=["message"]`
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
      `✅ <b>AetherQuant Telegram Connected!</b> Full mobile control (paper mode).\n\nTap /menu for buttons, /help for all commands, or type a question for the AI chat.`,
      undefined,
      mainMenuKeyboard()
    );
  }
}
