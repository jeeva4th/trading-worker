import fs from 'fs';
import path from 'path';
import { Bot, InlineKeyboard, InputFile } from 'grammy';
import { escapeTelegramHtml, formatMarkdownForTelegramHtml } from '../notifications/telegram';
import { StrategyId, TelegramConfig } from '../types';
import { TelegramSecurityGuard } from './auth';
import { renderCandlesSnapshotPng, renderEquityCurvePng } from './chartRenderer';
import { HitlTelegramManager } from './hitl';
import {
  renderConfirmScreen,
  renderHitlMenu,
  renderMainCockpit,
  renderMarketsMenu,
  renderPositionCard,
  renderPositionsMenu,
  renderStrategiesMenu,
  renderWorkerRiskMenu
} from './menus/cockpit';
import { parseNaturalLanguageIntent } from './nlRouter';
import { TieredTelegramRouter } from './notifier';
import { CommandCenterDeps, DestructiveActionType, NotificationTier } from './types';
import { SystemHealthWatchdog } from './watchdog';

export class TelegramCommandCenter {
  private bot: Bot | null = null;
  private running = false;
  private startedAt: number | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private expiryTimer: NodeJS.Timeout | null = null;

  public readonly security: TelegramSecurityGuard;
  public readonly router: TieredTelegramRouter;
  public readonly hitl: HitlTelegramManager;
  private watchdog: SystemHealthWatchdog | null = null;

  private botToken = '';
  private defaultChatId = '';
  private publicWebAppUrl: string;

  constructor(
    private dataDir = path.join(process.cwd(), 'data'),
    private deps?: CommandCenterDeps
  ) {
    this.security = new TelegramSecurityGuard(dataDir);
    this.router = new TieredTelegramRouter();
    this.hitl = new HitlTelegramManager();
    this.publicWebAppUrl = process.env.PUBLIC_WEBAPP_URL || '';
    this.loadConfig();
  }

  private loadConfig(): void {
    const cfgPath = path.join(this.dataDir, 'telegram_config.json');
    let cfg: Partial<TelegramConfig> = {};
    try {
      if (fs.existsSync(cfgPath)) {
        cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      }
    } catch {}
    this.botToken = process.env.TELEGRAM_BOT_TOKEN || cfg.botToken || '';
    this.defaultChatId = process.env.ALLOWED_CHAT_ID || cfg.chatId || '';
    if (this.defaultChatId) {
      const autoUsers = /^\d+$/.test(this.defaultChatId.trim()) ? [this.defaultChatId.trim()] : [];
      this.security.updateWhitelists(autoUsers, [this.defaultChatId]);
    }
  }

  setDeps(deps: CommandCenterDeps): void {
    this.deps = deps;
  }

  getBotToken(): string {
    return this.botToken;
  }

  getStatus() {
    return {
      running: this.running,
      startedAt: this.startedAt,
      reconnectAttempts: this.reconnectAttempts,
      hasToken: Boolean(this.botToken),
      defaultChatId: this.defaultChatId ? `${this.defaultChatId.slice(0, 4)}***` : '',
      quietHours: this.router.getConfig(),
      watchdog: this.watchdog?.getStatus() ?? null
    };
  }

  async sendTiered(tier: NotificationTier, html: string, dedupKey?: string, keyboard?: InlineKeyboard): Promise<boolean> {
    if (!this.bot || !this.defaultChatId) return false;
    return this.router.enqueue({
      tier,
      dedupKey,
      sendFn: async silent => {
        await this.bot!.api.sendMessage(this.defaultChatId, html, {
          parse_mode: 'HTML',
          disable_notification: silent,
          reply_markup: keyboard
        });
      }
    });
  }

  async start(): Promise<{ ok: boolean; reason?: string }> {
    this.loadConfig();
    if (!this.botToken) {
      return { ok: false, reason: 'TELEGRAM_BOT_TOKEN not configured' };
    }
    if (this.running && this.bot) {
      return { ok: true };
    }

    const bot = new Bot(this.botToken);
    this.bot = bot;

    // 1. Zero-Trust Security Middleware
    bot.use(async (ctx, next) => {
      const msg: any = ctx.message || ctx.callbackQuery?.message;
      const isForwarded = Boolean(msg?.forward_origin || msg?.forward_date || msg?.forward_from);
      const auth = this.security.isAuthorized({
        userId: ctx.from?.id,
        chatId: ctx.chat?.id,
        isForwarded
      });
      if (!auth.ok) {
        this.security.audit({
          userId: String(ctx.from?.id || 'unknown'),
          username: ctx.from?.username,
          chatId: String(ctx.chat?.id || 'unknown'),
          action: 'INCOMING_UPDATE',
          result: 'BLOCKED',
          detail: auth.reason
        });
        return; // Silently drop unauthorized / forwarded messages
      }
      await next();
    });

    this.registerHandlers(bot);

    try {
      await bot.api.setMyCommands([
        { command: 'menu', description: 'Open single-message Mobile Cockpit' },
        { command: 'positions', description: 'Manage open positions & SL/TP' },
        { command: 'trade', description: 'Quick trade wizard: /trade BTC/USDT LONG' },
        { command: 'backtest', description: 'Run backtest + equity PNG' },
        { command: 'india', description: 'India NSE/NIFTY intelligence' },
        { command: 'news', description: 'World macro news & veto status' },
        { command: 'audit', description: 'Recent Telegram command audit log' }
      ]);
    } catch {}

    this.running = true;
    this.startedAt = Date.now();
    this.reconnectAttempts = 0;

    if (this.deps) {
      this.watchdog = new SystemHealthWatchdog(this.deps, async (html, kb) => {
        await this.sendTiered('CRITICAL', html, 'watchdog_stall', kb);
      });
      this.watchdog.start(20_000);
    }

    this.expiryTimer = setInterval(() => {
      if (this.bot) void this.hitl.expireStaleProposals(this.bot);
    }, 15_000);
    this.expiryTimer.unref?.();

    const startPollingLoop = () => {
      if (!this.running || !this.bot) return;
      this.bot.start({ drop_pending_updates: true }).catch(() => {
        if (!this.running) return;
        this.reconnectAttempts += 1;
        const delay = Math.min(30_000, 1000 * Math.pow(2, Math.min(5, this.reconnectAttempts)));
        this.reconnectTimer = setTimeout(startPollingLoop, delay);
        this.reconnectTimer.unref?.();
      });
    };
    startPollingLoop();

    return { ok: true };
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.expiryTimer) clearInterval(this.expiryTimer);
    this.watchdog?.stop();
    if (this.bot) {
      await this.bot.stop().catch(() => {});
      this.bot = null;
    }
  }

  private registerHandlers(bot: Bot): void {
    const editOrReply = async (ctx: any, html: string, keyboard: InlineKeyboard) => {
      try {
        if (ctx.callbackQuery) {
          await ctx.editMessageText(html, { parse_mode: 'HTML', reply_markup: keyboard });
          return;
        }
      } catch {}
      await ctx.reply(html, { parse_mode: 'HTML', reply_markup: keyboard });
    };

    bot.command(['start', 'menu'], async ctx => {
      if (!this.deps) return;
      const scr = renderMainCockpit(this.deps, this.publicWebAppUrl);
      const sent = await ctx.reply(scr.html, { parse_mode: 'HTML', reply_markup: scr.keyboard });
      try { await ctx.api.pinChatMessage(ctx.chat.id, sent.message_id, { disable_notification: true }); } catch {}
    });

    bot.command('positions', async ctx => {
      if (!this.deps) return;
      const scr = renderPositionsMenu(this.deps);
      await ctx.reply(scr.html, { parse_mode: 'HTML', reply_markup: scr.keyboard });
    });

    bot.command('india', async ctx => {
      if (!this.deps) return;
      const txt = await this.deps.getIndiaSummary();
      await ctx.reply(formatMarkdownForTelegramHtml(txt), { parse_mode: 'HTML' });
    });

    bot.command('news', async ctx => {
      if (!this.deps) return;
      const txt = await this.deps.getMacroSummary();
      await ctx.reply(formatMarkdownForTelegramHtml(txt), { parse_mode: 'HTML' });
    });

    bot.command('audit', async ctx => {
      const logs = this.security.readAuditLog(10);
      const body = logs.length === 0
        ? 'No audit entries yet.'
        : logs.map(l => `${l.isoTime.slice(11, 19)} | ${l.userId} | ${l.action} | ${l.result}`).join('\n');
      await ctx.reply(`<b>🔒 TELEGRAM AUDIT LOG (Last 10)</b>\n<pre>${escapeTelegramHtml(body)}</pre>`, { parse_mode: 'HTML' });
    });

    bot.command('trade', async ctx => {
      if (!this.deps) return;
      const parts = (ctx.match || '').trim().split(/\s+/);
      const sym = (parts[0] || this.deps.getState().symbol).toUpperCase();
      const side = (parts[1] || 'LONG').toUpperCase() === 'SHORT' ? 'SELL' : 'BUY';
      const st = this.deps.getState();
      const nonce = this.security.createPendingAction('MANUAL_TRADE', { symbol: sym, action: side }, String(ctx.from!.id));
      const scr = renderConfirmScreen({
        title: `MANUAL ${side} ${sym}`,
        detail: `Risk/Trade: ${st.riskConfig?.riskPerTradePercent ?? 0.5}% | TF: ${st.timeframe} | Equity: $${st.equity.toFixed(2)}`,
        nonce: nonce.nonce
      });
      await ctx.reply(scr.html, { parse_mode: 'HTML', reply_markup: scr.keyboard });
    });

    bot.command('backtest', async ctx => {
      if (!this.deps) return;
      const parts = (ctx.match || '').trim().split(/\s+/);
      const st = this.deps.getState();
      const sym = (parts[0] || st.symbol).toUpperCase();
      const tf = parts[1] || st.timeframe;
      const strat = (parts[2] || st.strategyId) as StrategyId;
      const waitMsg = await ctx.reply(`⏳ Running backtest: <code>${escapeTelegramHtml(sym)} ${tf} (${strat})</code>...`, { parse_mode: 'HTML' });
      try {
        const res = await this.deps.runBacktest(sym, tf, strat);
        const png = renderEquityCurvePng(res.equityCurve || []);
        const summary = [
          `<b>📊 BACKTEST: ${escapeTelegramHtml(sym)} (${tf})</b>`,
          `<pre>` +
            `STRATEGY : ${escapeTelegramHtml(strat)}\n` +
            `RETURN   : ${res.totalPnlPercent >= 0 ? '+' : ''}${res.totalPnlPercent.toFixed(2)}%\n` +
            `TRADES   : ${res.totalTrades} | WIN RATE: ${res.winRate.toFixed(1)}%\n` +
            `PF       : ${res.profitFactor.toFixed(2)} | MAX DD: ${res.maxDrawdownPercent.toFixed(2)}%` +
            `</pre>`
        ].join('\n');
        await ctx.replyWithPhoto(new InputFile(png, 'equity.png'), { caption: summary, parse_mode: 'HTML' });
        try { await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id); } catch {}
      } catch (err: any) {
        await ctx.api.editMessageText(ctx.chat.id, waitMsg.message_id, `❌ Backtest failed: ${escapeTelegramHtml(err.message)}`, { parse_mode: 'HTML' });
      }
    });

    // Callback Query Router
    bot.on('callback_query:data', async ctx => {
      if (!this.deps) return;
      const data = ctx.callbackQuery.data;
      const uid = String(ctx.from.id);
      const cid = String(ctx.chat?.id || '');
      await ctx.answerCallbackQuery().catch(() => {});

      if (data === 'menu:main') {
        const s = renderMainCockpit(this.deps, this.publicWebAppUrl);
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data === 'menu:positions') {
        const s = renderPositionsMenu(this.deps);
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data === 'menu:worker') {
        const s = renderWorkerRiskMenu(this.deps);
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data === 'menu:strategies') {
        const s = renderStrategiesMenu(this.deps);
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data === 'menu:markets') {
        const s = renderMarketsMenu();
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data === 'menu:hitl') {
        const s = renderHitlMenu(this.deps);
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data === 'menu:council') {
        const st = this.deps.getState();
        const c = st.lastCouncilDecision;
        const html = `<b>🧠 HTF AI COUNCIL &amp; REGIME</b>\n<pre>ACTION : ${c?.action ?? 'WAIT'} (${c?.consensusScore ?? 0}%)\nREGIME : ${st.lastMarketRegime?.regime ?? '—'}\nSUMMARY: ${escapeTelegramHtml(c?.summary || st.lastMarketRegime?.summary || '—')}</pre>`;
        return editOrReply(ctx, html, new InlineKeyboard().text('🔄 Refresh', 'menu:council').text('◀️ Back', 'menu:main'));
      }

      // Position actions
      if (data.startsWith('pos:view:')) {
        const s = renderPositionCard(this.deps, data.slice(9));
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data.startsWith('pos:be:')) {
        const sym = data.slice(7);
        this.deps.moveSlToBreakeven(sym);
        this.security.audit({ userId: uid, chatId: cid, action: `MOVE_BE:${sym}`, result: 'ALLOWED' });
        const s = renderPositionCard(this.deps, sym);
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data.startsWith('pos:trail:')) {
        const sym = data.slice(10);
        this.deps.enableTrailingStop(sym);
        this.security.audit({ userId: uid, chatId: cid, action: `ENABLE_TRAIL:${sym}`, result: 'ALLOWED' });
        const s = renderPositionCard(this.deps, sym);
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data.startsWith('pos:close50:')) {
        const sym = data.slice(12);
        this.deps.closePosition(sym, 0.5, 'Telegram Close 50%');
        this.security.audit({ userId: uid, chatId: cid, action: `CLOSE_50:${sym}`, result: 'ALLOWED' });
        const s = renderPositionsMenu(this.deps);
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data.startsWith('pos:chart:')) {
        const sym = data.slice(10);
        const st = this.deps.getState();
        const pos = st.positions.find(p => p.symbol === sym);
        const candles = await this.deps.fetchCandles(sym, st.timeframe, 60);
        const png = renderCandlesSnapshotPng({ candles, entryPrice: pos?.entryPrice, stopLoss: pos?.stopLoss, takeProfit: pos?.takeProfit });
        await ctx.replyWithPhoto(new InputFile(png, 'position.png'), { caption: `📸 ${escapeTelegramHtml(sym)} (${st.timeframe})`, parse_mode: 'HTML' });
        return;
      }

      // Worker & Risk controls
      if (data === 'wrk:start') { await this.deps.startBot(); return editOrReply(ctx, renderWorkerRiskMenu(this.deps).html, renderWorkerRiskMenu(this.deps).keyboard); }
      if (data === 'wrk:stop') { this.deps.stopBot(); return editOrReply(ctx, renderWorkerRiskMenu(this.deps).html, renderWorkerRiskMenu(this.deps).keyboard); }
      if (data === 'wrk:pause60') { this.deps.pauseBot(60); return editOrReply(ctx, renderWorkerRiskMenu(this.deps).html, renderWorkerRiskMenu(this.deps).keyboard); }
      if (data === 'wrk:pause240') { this.deps.pauseBot(240); return editOrReply(ctx, renderWorkerRiskMenu(this.deps).html, renderWorkerRiskMenu(this.deps).keyboard); }

      if (data.startsWith('risk:rpt:')) {
        const delta = Number(data.slice(9));
        const cur = this.deps.getState().riskConfig?.riskPerTradePercent ?? 0.5;
        this.deps.updateRiskConfig({ riskPerTradePercent: Math.max(0.1, Math.min(2.0, Number((cur + delta).toFixed(2)))) });
        const s = renderWorkerRiskMenu(this.deps);
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data.startsWith('risk:mdl:')) {
        const delta = Number(data.slice(9));
        const cur = this.deps.getState().riskConfig?.maxDailyLossPercent ?? 2.0;
        this.deps.updateRiskConfig({ maxDailyLossPercent: Math.max(0.5, Math.min(5.0, Number((cur + delta).toFixed(2)))) });
        const s = renderWorkerRiskMenu(this.deps);
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data.startsWith('inst:toggle:')) {
        this.deps.toggleInstrument(data.slice(12));
        const s = renderWorkerRiskMenu(this.deps);
        return editOrReply(ctx, s.html, s.keyboard);
      }
      if (data.startsWith('strat:set:')) {
        this.deps.setStrategy(data.slice(10) as StrategyId);
        const s = renderStrategiesMenu(this.deps);
        return editOrReply(ctx, s.html, s.keyboard);
      }

      // Markets / India / Macro
      if (data === 'mkt:scan') {
        const rows = await this.deps.scanSetups(this.deps.getState().timeframe);
        const lines = rows.map(r => `${r.symbol.padEnd(10)} ${r.signal.padEnd(4)} ${r.score}% (${r.regime})`).join('\n');
        return editOrReply(ctx, `<b>🔍 CONFLUENCE SCAN</b>\n<pre>${escapeTelegramHtml(lines || 'No setups')}</pre>`, new InlineKeyboard().text('🔄 Rescan', 'mkt:scan').text('◀️ Back', 'menu:markets'));
      }
      if (data === 'mkt:india') {
        const txt = await this.deps.getIndiaSummary();
        return editOrReply(ctx, formatMarkdownForTelegramHtml(txt), new InlineKeyboard().text('◀️ Back', 'menu:markets'));
      }
      if (data === 'mkt:news') {
        const txt = await this.deps.getMacroSummary();
        return editOrReply(ctx, formatMarkdownForTelegramHtml(txt), new InlineKeyboard().text('◀️ Back', 'menu:markets'));
      }

      // HITL Approval Actions (with expiry enforcement)
      if (data.startsWith('hitl:')) {
        const parts = data.split(':');
        const mode = parts[1];
        const propId = mode === 'mute' ? parts[3] : parts[2];
        const check = this.hitl.canExecuteProposal(propId);
        if (!check.ok && mode !== 'skip') {
          this.security.audit({ userId: uid, chatId: cid, action: `HITL_${mode.toUpperCase()}`, result: 'EXPIRED', detail: check.reason });
          await ctx.reply(`⌛ ${escapeTelegramHtml(check.reason || 'Expired')}`, { parse_mode: 'HTML' });
          return;
        }
        if (mode === 'mute') {
          const sym = parts[2];
          this.hitl.muteSymbol(sym, 2 * 3600_000);
          await this.deps.resolveHitlProposal(propId, 'SKIP');
          this.hitl.markResolved(propId);
          return ctx.reply(`🔇 Muted ${escapeTelegramHtml(sym)} for 2 hours.`, { parse_mode: 'HTML' });
        }
        const decision = mode === 'full' ? 'APPROVE_FULL' : mode === 'half' ? 'APPROVE_HALF' : 'SKIP';
        await this.deps.resolveHitlProposal(propId, decision);
        this.hitl.markResolved(propId);
        this.security.audit({ userId: uid, chatId: cid, action: `HITL_${decision}`, result: 'ALLOWED', detail: propId });
        return ctx.reply(`✅ HITL ${decision} executed (${propId}).`);
      }

      // 2-Step Confirmation Request (`ask:<ACTION>[:payload]`)
      if (data.startsWith('ask:')) {
        const [, rawAction, extra] = data.split(':');
        const action = rawAction as DestructiveActionType;
        const nonce = this.security.createPendingAction(action, { extra }, uid);
        const scr = renderConfirmScreen({
          title: `${action}${extra ? ` (${extra})` : ''}`,
          detail: `Tap Confirm within 30s to execute ${action}.`,
          nonce: nonce.nonce
        });
        return editOrReply(ctx, scr.html, scr.keyboard);
      }

      // 2-Step Confirmation Execution (`nonce:confirm:<nonce>`)
      if (data.startsWith('nonce:confirm:')) {
        const nonce = data.slice(14);
        const res = this.security.consumePendingAction(nonce, uid);
        if (!res.ok || !res.item) {
          this.security.audit({ userId: uid, chatId: cid, action: 'NONCE_CONFIRM', result: 'EXPIRED', detail: res.reason });
          return editOrReply(ctx, `⌛ <b>Action Rejected</b>\n${escapeTelegramHtml(res.reason || 'Invalid nonce')}`, new InlineKeyboard().text('◀️ Cockpit', 'menu:main'));
        }
        const { action, payload } = res.item;
        if (action === 'KILL_SWITCH' || action === 'EMERGENCY_STOP') {
          this.deps.emergencyStop('Telegram 2-Step Kill Switch');
          this.deps.closeAllPositions('Telegram Kill Switch Flatten');
        } else if (action === 'CLOSE_ALL') {
          this.deps.closeAllPositions('Telegram 2-Step Close All');
        } else if (action === 'RESET_CIRCUIT_BREAKER') {
          this.deps.resetCircuitBreakers();
        } else if (action === 'CLOSE_POSITION' && payload.extra) {
          this.deps.closePosition(payload.extra, 1.0, 'Telegram 2-Step Close 100%');
        } else if (action === 'MANUAL_TRADE') {
          await this.deps.executeManualTrade(payload.symbol, payload.action);
        } else if (action === 'PROMOTE_MODEL') {
          this.deps.approveChallenger?.();
        } else if (action === 'ROLLBACK_MODEL') {
          this.deps.rollbackChampion?.();
        }
        this.security.audit({ userId: uid, chatId: cid, action, result: 'CONFIRMED', detail: JSON.stringify(payload) });
        const s = renderMainCockpit(this.deps, this.publicWebAppUrl);
        return editOrReply(ctx, s.html, s.keyboard);
      }

      if (data.startsWith('nonce:cancel:')) {
        this.security.cancelPendingAction(data.slice(13), uid);
        this.security.audit({ userId: uid, chatId: cid, action: 'NONCE_CANCEL', result: 'CANCELLED' });
        const s = renderMainCockpit(this.deps, this.publicWebAppUrl);
        return editOrReply(ctx, s.html, s.keyboard);
      }
    });

    // Natural Language & Solana Mint Router
    bot.on('message:text', async ctx => {
      if (!this.deps) return;
      const text = ctx.message.text.trim();
      if (text.startsWith('/')) return;

      const intent = parseNaturalLanguageIntent(text);
      const uid = String(ctx.from.id);
      const cid = String(ctx.chat.id);

      if (intent.type === 'DEX_AUDIT') {
        const wait = await ctx.reply(`🛡️ Auditing Solana mint <code>${escapeTelegramHtml(intent.mint)}</code>...`, { parse_mode: 'HTML' });
        try {
          const rep = await this.deps.analyzeDexMint(intent.mint);
          const html = [
            `<b>🛡️ DEX SHIELD: ${escapeTelegramHtml(rep.symbol)} (${escapeTelegramHtml(rep.name)})</b>`,
            `<pre>` +
              `VERDICT  : ${rep.tradeAllowed ? 'ALLOW' : 'BLOCK'} (${rep.verdict})\n` +
              `SCORE    : ${rep.score}/100\n` +
              `LIQUIDITY: $${(rep.market.liquidityTotalUsd ?? 0).toLocaleString()}\n` +
              `MCAP/FDV : $${(rep.market.marketCapUsd ?? 0).toLocaleString()} / $${(rep.market.fdvUsd ?? 0).toLocaleString()}\n` +
              `SELL IMP : -${rep.sellImpactEstimate.topHolderDropPct}%` +
              `</pre>`
          ].join('\n');
          await ctx.api.editMessageText(ctx.chat.id, wait.message_id, html, { parse_mode: 'HTML' });
        } catch (err: any) {
          await ctx.api.editMessageText(ctx.chat.id, wait.message_id, `❌ DEX audit failed: ${escapeTelegramHtml(err.message)}`, { parse_mode: 'HTML' });
        }
        return;
      }

      if (intent.type === 'PAUSE_BOT') {
        this.deps.pauseBot(intent.minutes);
        this.security.audit({ userId: uid, chatId: cid, action: `NL_PAUSE_${intent.minutes}M`, result: 'ALLOWED' });
        return ctx.reply(`⏸️ Worker paused for ${intent.minutes} minutes.`);
      }
      if (intent.type === 'RESUME_BOT') {
        this.deps.resumeBot();
        this.security.audit({ userId: uid, chatId: cid, action: 'NL_RESUME', result: 'ALLOWED' });
        return ctx.reply(`▶️ Worker resumed.`);
      }
      if (intent.type === 'SCAN_SETUPS') {
        const rows = await this.deps.scanSetups(this.deps.getState().timeframe);
        const lines = rows.map(r => `${r.symbol} | ${r.signal} | ${r.score}% | ${r.regime}`).join('\n');
        return ctx.reply(`<b>🔍 SETUPS</b>\n<pre>${escapeTelegramHtml(lines || 'None')}</pre>`, { parse_mode: 'HTML' });
      }
      if (intent.type === 'KILL_SWITCH') {
        const nonce = this.security.createPendingAction('KILL_SWITCH', {}, uid);
        const scr = renderConfirmScreen({ title: 'KILL SWITCH', detail: 'Confirm emergency stop & flatten all positions.', nonce: nonce.nonce });
        return ctx.reply(scr.html, { parse_mode: 'HTML', reply_markup: scr.keyboard });
      }
      if (intent.type === 'MOVE_BE') {
        const targetSym = intent.symbolHint || this.deps.getState().positions[0]?.symbol;
        if (!targetSym) return ctx.reply('No matching open position found.');
        this.deps.moveSlToBreakeven(targetSym);
        return ctx.reply(`🎯 Moved ${escapeTelegramHtml(targetSym)} SL to breakeven.`, { parse_mode: 'HTML' });
      }
      if (intent.type === 'CLOSE_PARTIAL') {
        const targetSym = intent.symbolHint || this.deps.getState().positions[0]?.symbol;
        if (!targetSym) return ctx.reply('No matching open position found.');
        const nonce = this.security.createPendingAction('CLOSE_POSITION', { extra: targetSym }, uid);
        const scr = renderConfirmScreen({ title: `CLOSE ${targetSym}`, detail: `Confirm closing ${targetSym}.`, nonce: nonce.nonce });
        return ctx.reply(scr.html, { parse_mode: 'HTML', reply_markup: scr.keyboard });
      }

      if (this.deps.askChatAgent) {
        const draft = await ctx.reply('🤔 Thinking...');
        try {
          const res = await this.deps.askChatAgent(intent.query, cid);
          const html = formatMarkdownForTelegramHtml(res.reply);
          await ctx.api.editMessageText(ctx.chat.id, draft.message_id, html.slice(0, 3900), { parse_mode: 'HTML' });
        } catch (err: any) {
          await ctx.api.editMessageText(ctx.chat.id, draft.message_id, `❌ ${escapeTelegramHtml(err.message)}`, { parse_mode: 'HTML' });
        }
      }
    });

    bot.on('message:voice', async ctx => {
      await ctx.reply('🎙️ Voice note received. Local Whisper STT endpoint is not configured—please type your command or use /menu.');
    });
  }
}
