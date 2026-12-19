import { Bot, InlineKeyboard, InputFile } from 'grammy';
import { PendingHitlProposal } from '../engine/paperTrader';
import { MlEntryPrediction } from '../intelligence/mlEntryGate';
import { escapeTelegramHtml } from '../notifications/telegram';
import { Candle } from '../types';
import { renderCandlesSnapshotPng } from './chartRenderer';

export interface TrackedHitlMessage {
  proposalId: string;
  symbol: string;
  chatId: string;
  messageId: number;
  isPhoto: boolean;
  expiresAtMs: number;
  resolved: boolean;
}

export class HitlTelegramManager {
  private tracked = new Map<string, TrackedHitlMessage>();
  private mutedUntil = new Map<string, number>();

  isSymbolMuted(symbol: string, now = Date.now()): boolean {
    const until = this.mutedUntil.get(symbol.toUpperCase());
    if (!until) return false;
    if (now > until) {
      this.mutedUntil.delete(symbol.toUpperCase());
      return false;
    }
    return true;
  }

  muteSymbol(symbol: string, durationMs = 2 * 60 * 60 * 1000, now = Date.now()): void {
    this.mutedUntil.set(symbol.toUpperCase(), now + durationMs);
  }

  canExecuteProposal(proposalId: string, now = Date.now()): { ok: boolean; reason?: string } {
    const item = this.tracked.get(proposalId);
    if (!item) return { ok: true }; // untracked (e.g. direct API)
    if (item.resolved) return { ok: false, reason: 'HITL proposal already resolved' };
    if (now > item.expiresAtMs) return { ok: false, reason: 'HITL proposal expired — execution blocked' };
    return { ok: true };
  }

  markResolved(proposalId: string): void {
    const item = this.tracked.get(proposalId);
    if (item) item.resolved = true;
  }

  async pushHitlProposal(params: {
    bot: Bot;
    chatId: string;
    proposal: PendingHitlProposal;
    candles: Candle[];
    mlPred?: MlEntryPrediction | null;
    htfBiasText?: string;
    riskPercent?: number;
  }): Promise<void> {
    const { bot, chatId, proposal, candles, mlPred, htfBiasText, riskPercent } = params;
    if (this.isSymbolMuted(proposal.symbol)) return;

    const rr = Math.abs(proposal.takeProfit - proposal.entryPrice) /
      Math.max(1e-8, Math.abs(proposal.entryPrice - proposal.stopLoss));

    const caption = [
      `🎯 <b>HITL TRADE APPROVAL: ${escapeTelegramHtml(proposal.symbol)} (${proposal.side})</b>`,
      `<pre>` +
        `TIMEFRAME : ${proposal.timeframe}\n` +
        `ENTRY     : ${proposal.entryPrice.toFixed(4)}\n` +
        `STOP LOSS : ${proposal.stopLoss.toFixed(4)}\n` +
        `TAKE PROF : ${proposal.takeProfit.toFixed(4)}\n` +
        `NET R:R   : 1:${rr.toFixed(2)} | RISK: ${riskPercent ?? 0.5}%\n` +
        `CONVICTION: ${proposal.convictionScore}% | REGIME: ${escapeTelegramHtml(proposal.regime)}` +
        (htfBiasText ? `\nHTF BIAS  : ${escapeTelegramHtml(htfBiasText)}` : '') +
        (mlPred ? `\nML WIN P  : ${(mlPred.winProbability * 100).toFixed(1)}% (${mlPred.regimeState})` : '') +
        `</pre>`,
      `<i>${escapeTelegramHtml(proposal.reason)}</i>`
    ].join('\n');

    const kb = new InlineKeyboard()
      .text('✅ Approve 100%', `hitl:full:${proposal.proposalId}`)
      .text('⚖️ Half Size 50%', `hitl:half:${proposal.proposalId}`)
      .row()
      .text('❌ Reject', `hitl:skip:${proposal.proposalId}`)
      .text('🔇 Mute Symbol 2h', `hitl:mute:${proposal.symbol}:${proposal.proposalId}`);

    try {
      const png = renderCandlesSnapshotPng({
        candles,
        entryPrice: proposal.entryPrice,
        stopLoss: proposal.stopLoss,
        takeProfit: proposal.takeProfit
      });
      const msg = await bot.api.sendPhoto(chatId, new InputFile(png, `${proposal.symbol.replace('/', '_')}.png`), {
        caption,
        parse_mode: 'HTML',
        reply_markup: kb
      });
      this.tracked.set(proposal.proposalId, {
        proposalId: proposal.proposalId,
        symbol: proposal.symbol,
        chatId,
        messageId: msg.message_id,
        isPhoto: true,
        expiresAtMs: proposal.expiresAtMs,
        resolved: false
      });
    } catch {
      const msg = await bot.api.sendMessage(chatId, caption, {
        parse_mode: 'HTML',
        reply_markup: kb
      });
      this.tracked.set(proposal.proposalId, {
        proposalId: proposal.proposalId,
        symbol: proposal.symbol,
        chatId,
        messageId: msg.message_id,
        isPhoto: false,
        expiresAtMs: proposal.expiresAtMs,
        resolved: false
      });
    }
  }

  async expireStaleProposals(bot: Bot, now = Date.now()): Promise<void> {
    for (const [id, item] of this.tracked.entries()) {
      if (item.resolved || now <= item.expiresAtMs) continue;
      item.resolved = true;
      const expiredText = `⌛ <b>EXPIRED: ${escapeTelegramHtml(item.symbol)}</b>\nSetup timed out before approval. Execution disabled.`;
      try {
        if (item.isPhoto) {
          await bot.api.editMessageCaption(item.chatId, item.messageId, {
            caption: expiredText,
            parse_mode: 'HTML',
            reply_markup: { inline_keyboard: [] }
          });
        } else {
          await bot.api.editMessageText(item.chatId, item.messageId, expiredText, {
            parse_mode: 'HTML',
            reply_markup: { inline_keyboard: [] }
          });
        }
      } catch {}
      this.tracked.delete(id);
    }
  }
}
