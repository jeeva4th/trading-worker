import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DestructiveActionType, TelegramAuditEntry } from './types';

export interface PendingConfirmation {
  nonce: string;
  action: DestructiveActionType;
  payload: Record<string, any>;
  userId: string;
  createdAt: number;
  expiresAt: number;
}

export interface SecurityConfig {
  allowedUserIds: string[];
  allowedChatIds: string[];
  adminPin?: string;
  nonceTtlMs?: number;
}

/**
 * Zero-Trust Security Middleware for Telegram Mobile Command Center:
 * - Hard whitelist on userId & chatId (silently drops unauthorized/forwarded commands)
 * - 30-second single-use action nonce for destructive/capital-impacting commands
 * - Optional PIN guard for live mode / risk cap escalation
 * - Immutable JSONL audit log (data/telegram_audit.log)
 */
export class TelegramSecurityGuard {
  private allowedUserIds: Set<string>;
  private allowedChatIds: Set<string>;
  private adminPin: string;
  private nonceTtlMs: number;
  private pending = new Map<string, PendingConfirmation>();
  private auditLogPath: string;

  constructor(dataDir = path.join(process.cwd(), 'data'), config?: Partial<SecurityConfig>) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.auditLogPath = path.join(dataDir, 'telegram_audit.log');

    const envUsers = (process.env.ALLOWED_TELEGRAM_USER_IDS || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const envChats = (process.env.ALLOWED_CHAT_ID || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    this.allowedUserIds = new Set([...envUsers, ...(config?.allowedUserIds || []).map(String)]);
    this.allowedChatIds = new Set([...envChats, ...(config?.allowedChatIds || []).map(String)]);
    this.adminPin = config?.adminPin ?? process.env.TELEGRAM_ADMIN_PIN ?? '';
    this.nonceTtlMs = config?.nonceTtlMs ?? 30_000;
  }

  updateWhitelists(userIds: string[], chatIds: string[]): void {
    for (const u of userIds) if (u) this.allowedUserIds.add(String(u).trim());
    for (const c of chatIds) if (c) this.allowedChatIds.add(String(c).trim());
  }

  isAuthorized(params: {
    userId?: string | number;
    chatId?: string | number;
    isForwarded?: boolean;
  }): { ok: boolean; reason?: string } {
    if (params.isForwarded) {
      return { ok: false, reason: 'Forwarded commands are strictly rejected' };
    }
    const uid = params.userId !== undefined ? String(params.userId).trim() : '';
    const cid = params.chatId !== undefined ? String(params.chatId).trim() : '';

    if (!uid) {
      return { ok: false, reason: 'Missing Telegram userId' };
    }
    if (this.allowedUserIds.size > 0 && !this.allowedUserIds.has(uid)) {
      return { ok: false, reason: `Unauthorized userId ${uid}` };
    }
    if (this.allowedChatIds.size > 0 && cid && !this.allowedChatIds.has(cid)) {
      return { ok: false, reason: `Unauthorized chatId ${cid}` };
    }
    if (this.allowedUserIds.size === 0 && this.allowedChatIds.size === 0) {
      return { ok: false, reason: 'No ALLOWED_TELEGRAM_USER_IDS or ALLOWED_CHAT_ID configured (fail-closed)' };
    }
    return { ok: true };
  }

  requiresPin(action: DestructiveActionType): boolean {
    if (!this.adminPin) return false;
    return action === 'TOGGLE_LIVE_MODE' || action === 'RUN_SHELL';
  }

  verifyPin(pin: string): boolean {
    if (!this.adminPin) return true;
    return crypto.timingSafeEqual(
      Buffer.from(String(pin || '').padEnd(16, '\0')),
      Buffer.from(String(this.adminPin).padEnd(16, '\0'))
    );
  }

  createPendingAction(
    action: DestructiveActionType,
    payload: Record<string, any>,
    userId: string,
    now = Date.now()
  ): PendingConfirmation {
    // Prune expired nonces
    for (const [k, v] of this.pending.entries()) {
      if (now > v.expiresAt) this.pending.delete(k);
    }
    const nonce = crypto.randomBytes(5).toString('hex');
    const item: PendingConfirmation = {
      nonce,
      action,
      payload,
      userId: String(userId),
      createdAt: now,
      expiresAt: now + this.nonceTtlMs
    };
    this.pending.set(nonce, item);
    return item;
  }

  consumePendingAction(
    nonce: string,
    userId: string,
    now = Date.now()
  ): { ok: boolean; item?: PendingConfirmation; reason?: string } {
    const item = this.pending.get(nonce);
    if (!item) {
      return { ok: false, reason: 'Confirmation nonce not found or already used' };
    }
    this.pending.delete(nonce);
    if (item.userId !== String(userId)) {
      return { ok: false, reason: 'Nonce bound to a different user' };
    }
    if (now > item.expiresAt) {
      return { ok: false, reason: 'Confirmation expired (> 30s). Please retry.' };
    }
    return { ok: true, item };
  }

  cancelPendingAction(nonce: string, userId: string): boolean {
    const item = this.pending.get(nonce);
    if (!item || item.userId !== String(userId)) return false;
    this.pending.delete(nonce);
    return true;
  }

  audit(entry: Omit<TelegramAuditEntry, 'timestamp' | 'isoTime'>): void {
    const full: TelegramAuditEntry = {
      timestamp: Date.now(),
      isoTime: new Date().toISOString(),
      ...entry
    };
    try {
      fs.appendFileSync(this.auditLogPath, `${JSON.stringify(full)}\n`, 'utf8');
    } catch {}
  }

  readAuditLog(limit = 50): TelegramAuditEntry[] {
    try {
      if (!fs.existsSync(this.auditLogPath)) return [];
      const lines = fs.readFileSync(this.auditLogPath, 'utf8').trim().split('\n').filter(Boolean);
      return lines.slice(-limit).reverse().map(l => JSON.parse(l));
    } catch {
      return [];
    }
  }
}
