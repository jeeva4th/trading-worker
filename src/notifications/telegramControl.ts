/**
 * telegramControl.ts — pure, testable security + control primitives for the
 * Telegram bot interface.
 *
 * No network access. The only I/O is optional fs persistence for price
 * alerts (AlertStore) and the audit trail (AuditLog). Everything else is
 * in-memory and deterministic given an injectable clock (`now` params),
 * which makes the whole module unit-testable without mocks.
 *
 * Security posture:
 *  - Confirmation tokens are single-use, chat-bound, and short-lived.
 *  - A consume attempt from the WRONG chat does not burn the owner's
 *    token (see ConfirmationStore.consume) — otherwise anyone who saw a
 *    token could DoS a pending confirmation by tapping it first.
 *  - Settings changes go through a whitelist (SETTING_SPECS); unknown
 *    keys are rejected and risk-raising changes are flagged so the caller
 *    can demand an explicit confirmation before applying them.
 *  - Anything written to a log goes through sanitizeForLog first.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

/* ------------------------------------------------------------------ */
/* Text safety                                                         */
/* ------------------------------------------------------------------ */

/**
 * Escape text for Telegram HTML parse mode. Compatible with
 * escapeTelegramHtml in telegram.ts (same & < > handling).
 */
export function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Alias matching the name used in telegram.ts. */
export const escapeTelegramHtml = escapeHtml;

const REDACTED = '[REDACTED]';

/**
 * Strip secret-looking material from text before it reaches a log file,
 * an audit record, or a chat reply, then truncate.
 *
 * Redacts:
 *  - Telegram bot tokens (`123456789:AAE...`, incl. inside `bot<token>` URLs)
 *  - `api_key=...` / `secret: ...` / `token=...` / `password=...` style
 *    assignments and `Authorization: Bearer ...` headers
 *  - Well-known prefixed keys (sk-, ghp_, xoxb-, AKIA..., ...)
 *  - Long hex strings (>= 32 chars) and long base64-ish strings
 *    (>= 40 chars containing both letters and digits)
 */
export function sanitizeForLog(text: unknown, maxLength = 1000): string {
  let out = String(text ?? '');

  // Telegram bot tokens, bare or embedded in api.telegram.org/bot<token>/ URLs.
  out = out.replace(/\bbot\d{6,}:[A-Za-z0-9_-]{30,}\b/g, `bot${REDACTED}`);
  out = out.replace(/\b\d{6,}:[A-Za-z0-9_-]{30,}\b/g, REDACTED);

  // Authorization headers / bearer tokens.
  out = out.replace(/\b(authorization\s*[:=]\s*)(?:bearer\s+)?\S+/gi, `$1${REDACTED}`);
  out = out.replace(/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${REDACTED}`);

  // key=value / key: value assignments for secret-ish names.
  out = out.replace(
    /\b(api[_-]?key|api[_-]?secret|secret|access[_-]?token|auth[_-]?token|token|password|passwd|private[_-]?key|client[_-]?secret)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi,
    `$1$2${REDACTED}`,
  );

  // Well-known prefixed API keys.
  out = out.replace(
    /\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|xox[baprs]|AIza|AKIA)[-_][A-Za-z0-9_-]{8,}\b/g,
    REDACTED,
  );
  out = out.replace(/\bAKIA[A-Z0-9]{16}\b/g, REDACTED);

  // Single-use confirmation tokens typed as /confirm <token> or /cancel <token>.
  out = out.replace(/(\/(?:confirm|cancel)\s+)[0-9a-fA-F]{8,}\b/g, `$1${REDACTED}`);
  out = out.replace(/\b(?:confirm|cancel):[0-9a-fA-F]{8,}\b/g, (m) => `${m.split(':')[0]}:${REDACTED}`);

  // Long hex secrets (hashes/keys). 32+ hex chars.
  out = out.replace(/\b[0-9a-fA-F]{32,}\b/g, REDACTED);

  // Long base64/base64url secrets: 40+ chars with at least one letter and
  // one digit (avoids nuking long plain words or plain numbers).
  out = out.replace(
    /\b(?=[A-Za-z0-9+/=_-]*[A-Za-z])(?=[A-Za-z0-9+/=_-]*\d)[A-Za-z0-9+/=_-]{40,}\b/g,
    REDACTED,
  );

  if (maxLength > 0 && out.length > maxLength) {
    out = `${out.slice(0, maxLength)}…[truncated ${out.length - maxLength} chars]`;
  }
  return out;
}

/**
 * Split text into chunks of at most `maxLen` chars (default 3900, safely
 * under Telegram's 4096 limit), preferring paragraph then line boundaries.
 * Standalone equivalent of splitTelegramHtmlChunks in telegram.ts.
 */
export function chunkText(text: string, maxLen = 3900): string[] {
  const src = String(text ?? '').trim();
  if (!src) return [];
  const limit = Math.max(1, Math.floor(maxLen) || 3900);
  if (src.length <= limit) return [src];

  const chunks: string[] = [];
  let remaining = src;
  while (remaining.length > limit) {
    let splitAt = remaining.lastIndexOf('\n\n', limit);
    if (splitAt < limit * 0.4) splitAt = remaining.lastIndexOf('\n', limit);
    if (splitAt < limit * 0.4) splitAt = limit;
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks.filter((c) => c.length > 0);
}

/** Alias matching the name used in telegram.ts. */
export const splitTelegramHtmlChunks = chunkText;

/* ------------------------------------------------------------------ */
/* Confirmation tokens                                                 */
/* ------------------------------------------------------------------ */

export interface ConfirmableAction {
  type: string;
  label: string;
  payload?: Record<string, string>;
}

interface PendingConfirmation {
  chatId: string;
  userId?: string;
  action: ConfirmableAction;
  expiresAt: number;
}

/**
 * Single-use, chat-bound, expiring confirmation tokens for dangerous
 * actions (kill, flatten, risk-raising settings changes, ...).
 *
 * Wrong-chat policy: consume() from a chat other than the one the token
 * was issued to returns null and does NOT consume the token. Burning it
 * would let anyone who glimpses a token cancel the owner's pending
 * action; the token is random and short-lived, so leaving it alive for
 * its rightful owner is the safer failure mode.
 */
export class ConfirmationStore {
  private pending = new Map<string, PendingConfirmation>();

  create(
    chatId: string | number,
    action: ConfirmableAction,
    ttlMs = 120_000,
    now: number = Date.now(),
    userId?: string | number,
  ): string {
    this.prune(now);
    let token = crypto.randomBytes(8).toString('hex'); // 16 hex chars
    while (this.pending.has(token)) {
      token = crypto.randomBytes(8).toString('hex');
    }
    this.pending.set(token, {
      chatId: String(chatId),
      ...(userId !== undefined ? { userId: String(userId) } : {}),
      action,
      expiresAt: now + Math.max(0, ttlMs),
    });
    return token;
  }

  /**
   * Redeem a token. Returns the action exactly once, only to the chat it
   * was issued to, and only before expiry. Wrong chat -> null, token
   * left intact for its owner. Expired -> null, token discarded.
   */
  consume(
    token: string,
    chatId: string | number,
    now: number = Date.now(),
    userId?: string | number,
  ): ConfirmableAction | null {
    const entry = this.pending.get(String(token ?? ''));
    if (!entry) return null;
    if (entry.chatId !== String(chatId)) return null; // do not burn owner's token
    if (entry.userId !== undefined && String(userId ?? '') !== entry.userId) return null; // group member cannot confirm owner's action
    this.pending.delete(String(token));
    if (now > entry.expiresAt) return null;
    return entry.action;
  }

  /** Inspect a token without consuming it. Wrong chat / expired -> null. */
  peek(
    token: string,
    chatId?: string | number,
    now: number = Date.now(),
  ): ConfirmableAction | null {
    const entry = this.pending.get(String(token ?? ''));
    if (!entry) return null;
    if (now > entry.expiresAt) {
      this.pending.delete(String(token));
      return null;
    }
    if (chatId !== undefined && entry.chatId !== String(chatId)) return null;
    return entry.action;
  }

  /** Drop a token outright (e.g. user tapped Cancel). Returns true if it existed. */
  cancel(token: string, chatId?: string | number): boolean {
    const entry = this.pending.get(String(token ?? ''));
    if (!entry) return false;
    if (chatId !== undefined && entry.chatId !== String(chatId)) return false;
    return this.pending.delete(String(token));
  }

  get size(): number {
    return this.pending.size;
  }

  private prune(now: number): void {
    for (const [token, entry] of this.pending) {
      if (now > entry.expiresAt) this.pending.delete(token);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Rate limiting                                                       */
/* ------------------------------------------------------------------ */

export interface RateLimitResult {
  allowed: boolean;
  /** Ms until the next slot frees up; 0 when allowed. */
  retryAfterMs: number;
}

/** Sliding-window rate limiter, keyed by chat/user/command as the caller sees fit. */
export class RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly limit = 20,
    private readonly windowMs = 60_000,
  ) {}

  check(key: string, now: number = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length < this.limit) {
      recent.push(now);
      this.hits.set(key, recent);
      return { allowed: true, retryAfterMs: 0 };
    }
    this.hits.set(key, recent);
    const oldest = recent[0] ?? now;
    return { allowed: false, retryAfterMs: Math.max(0, oldest + this.windowMs - now) };
  }

  reset(key?: string): void {
    if (key === undefined) this.hits.clear();
    else this.hits.delete(key);
  }
}

/* ------------------------------------------------------------------ */
/* Audit log                                                           */
/* ------------------------------------------------------------------ */

export interface AuditEntryInput {
  chatId: string | number;
  userId?: string | number;
  command: string;
  action?: string;
  result: string;
  detail?: string;
}

export interface AuditEntry extends Omit<AuditEntryInput, 'chatId' | 'userId'> {
  ts: string;
  chatId: string;
  userId?: string;
}

const AUDIT_RING_SIZE = 200;

/**
 * Append-only audit trail for bot commands. Keeps the last 200 entries in
 * memory and, when a filePath is given, appends each entry as one JSON
 * line (JSONL). All free-text fields are sanitized. record() never throws:
 * auditing must not take the bot down.
 */
export class AuditLog {
  private ring: AuditEntry[] = [];

  constructor(private readonly filePath?: string) {}

  record(entry: AuditEntryInput): void {
    try {
      const clean: AuditEntry = {
        ts: new Date().toISOString(),
        chatId: String(entry.chatId ?? ''),
        ...(entry.userId !== undefined ? { userId: String(entry.userId) } : {}),
        command: sanitizeForLog(entry.command, 200),
        ...(entry.action !== undefined
          ? { action: sanitizeForLog(entry.action, 200) }
          : {}),
        result: sanitizeForLog(entry.result, 200),
        ...(entry.detail !== undefined
          ? { detail: sanitizeForLog(entry.detail, 1000) }
          : {}),
      };
      this.ring.push(clean);
      if (this.ring.length > AUDIT_RING_SIZE) {
        this.ring.splice(0, this.ring.length - AUDIT_RING_SIZE);
      }
      if (this.filePath) {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        fs.appendFileSync(this.filePath, `${JSON.stringify(clean)}\n`, 'utf8');
      }
    } catch {
      // Never throw: a failed audit write must not break command handling.
    }
  }

  /** The most recent `limit` entries, oldest first (log-tail order). */
  recent(limit = 50): AuditEntry[] {
    const n = Math.max(0, Math.floor(limit) || 0);
    return this.ring.slice(-n).map((e) => ({ ...e }));
  }
}

/* ------------------------------------------------------------------ */
/* Settings whitelist                                                  */
/* ------------------------------------------------------------------ */

export type SettingType = 'enum' | 'number' | 'int' | 'bool';

export interface SettingSpec {
  /** Alternative names accepted for this key (matching is case/-/_ insensitive). */
  aliases: string[];
  type: SettingType;
  min?: number;
  max?: number;
  values?: string[];
  label: string;
  /**
   * True when moving old -> new loosens risk controls, so the caller
   * should require explicit confirmation before applying.
   */
  riskRaisingWhen: (oldValue: unknown, newValue: unknown) => boolean;
}

const num = (v: unknown): number => Number(v);
const increases = (oldV: unknown, newV: unknown): boolean => num(newV) > num(oldV);
const decreases = (oldV: unknown, newV: unknown): boolean => num(newV) < num(oldV);
const neverRiskRaising = (): boolean => false;

/** Strictness ranking for gradeMode: higher = stricter = safer. */
const GRADE_MODE_STRICTNESS: Record<string, number> = {
  'aplus-only': 2,
  'a-and-aplus': 1,
  off: 0,
};

export const SETTING_SPECS: Record<string, SettingSpec> = {
  gradeMode: {
    aliases: ['grade', 'grademode'],
    type: 'enum',
    values: ['a-and-aplus', 'aplus-only', 'off'],
    label: 'Grade mode',
    // Risk-raising when moving to a less strict mode:
    // aplus-only -> a-and-aplus/off, a-and-aplus -> off.
    riskRaisingWhen: (oldV, newV) =>
      (GRADE_MODE_STRICTNESS[String(newV)] ?? 0) <
      (GRADE_MODE_STRICTNESS[String(oldV)] ?? 0),
  },
  riskPerTradePercent: {
    aliases: ['riskPercent', 'risk', 'riskpertrade'],
    type: 'number',
    min: 0.05,
    max: 2,
    label: 'Risk per trade %',
    riskRaisingWhen: increases,
  },
  maxGradeTradesPerDay: {
    aliases: ['maxgradetrades', 'gradetradesperday'],
    type: 'int',
    min: 1,
    max: 12,
    label: 'Max grade trades per day',
    riskRaisingWhen: increases,
  },
  useRetestEntries: {
    aliases: ['retestentries', 'retest'],
    type: 'bool',
    label: 'Use retest entries',
    // Turning retest confirmation off loosens entry discipline.
    riskRaisingWhen: (oldV, newV) => oldV === true && newV === false,
  },
  retestExpiryBars: {
    aliases: ['retestexpiry'],
    type: 'int',
    min: 1,
    max: 48,
    label: 'Retest expiry (bars)',
    // A longer window lets stale setups trigger entries.
    riskRaisingWhen: increases,
  },
  timeStopBars: {
    aliases: ['timestop'],
    type: 'int',
    min: 2,
    max: 200,
    label: 'Time stop (bars)',
    riskRaisingWhen: neverRiskRaising,
  },
  maxDailyTrades: {
    aliases: ['dailytrades'],
    type: 'int',
    min: 1,
    max: 50,
    label: 'Max daily trades',
    riskRaisingWhen: increases,
  },
  maxDailyLossPercent: {
    aliases: ['maxdailyloss', 'dailyloss'],
    type: 'number',
    min: 0.5,
    max: 10,
    label: 'Max daily loss %',
    riskRaisingWhen: increases,
  },
  maxOpenPositions: {
    aliases: ['openpositions', 'maxpositions'],
    type: 'int',
    min: 1,
    max: 5,
    label: 'Max open positions',
    riskRaisingWhen: increases,
  },
  minRiskRewardRatio: {
    aliases: ['minrr', 'minriskreward', 'rr'],
    type: 'number',
    min: 1.5,
    max: 10,
    label: 'Min risk/reward ratio',
    riskRaisingWhen: decreases,
  },
  lossCooldownMinutes: {
    aliases: ['losscooldown', 'cooldown'],
    type: 'int',
    min: 0,
    max: 1440,
    label: 'Loss cooldown (minutes)',
    riskRaisingWhen: decreases,
  },
  maxConsecutiveLosses: {
    aliases: ['maxlosses', 'consecutivelosses'],
    type: 'int',
    min: 1,
    max: 10,
    label: 'Max consecutive losses',
    riskRaisingWhen: increases,
  },
  maxPortfolioHeatPercent: {
    aliases: ['maxheat', 'portfolioheat', 'heat'],
    type: 'number',
    min: 0.5,
    max: 10,
    label: 'Max portfolio heat %',
    riskRaisingWhen: increases,
  },
  minSetupConfidence: {
    aliases: ['minconfidence', 'confidence'],
    type: 'number',
    min: 25,
    max: 95,
    label: 'Min setup confidence',
    riskRaisingWhen: decreases,
  },
};

export type ValidateSettingResult =
  | {
      ok: true;
      /** Canonical config key (aliases resolved). */
      key: string;
      value: unknown;
      oldValue: unknown;
      riskRaising: boolean;
      label: string;
      /** True when a numeric value was clamped into its allowed range. */
      clamped: boolean;
    }
  | { ok: false; error: string };

function normalizeKey(raw: string): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[-_\s]+/g, '');
}

function resolveSettingKey(keyRaw: string): string | null {
  const wanted = normalizeKey(keyRaw);
  if (!wanted) return null;
  for (const [key, spec] of Object.entries(SETTING_SPECS)) {
    if (normalizeKey(key) === wanted) return key;
    if (spec.aliases.some((a) => normalizeKey(a) === wanted)) return key;
  }
  return null;
}

const GRADE_MODE_VALUE_ALIASES: Record<string, string> = {
  'a+': 'aplus-only',
  aplus: 'aplus-only',
  'a-plus-only': 'aplus-only',
  'aplusonly': 'aplus-only',
  a: 'a-and-aplus',
  'a-and-a+': 'a-and-aplus',
  'a+and-a': 'a-and-aplus',
  none: 'off',
  disabled: 'off',
  disable: 'off',
};

const BOOL_VALUES: Record<string, boolean> = {
  true: true,
  on: true,
  yes: true,
  '1': true,
  false: false,
  off: false,
  no: false,
  '0': false,
};

/**
 * Validate a proposed settings change against the whitelist.
 *
 * - Unknown keys are rejected, listing the allowed keys.
 * - Bad enum/number/bool values are rejected with a reason.
 * - Numeric values are clamped into range; `clamped` reports whether that
 *   happened so the caller can tell the user the effective value.
 * - `riskRaising` flags changes that loosen risk controls (caller should
 *   confirm before applying). If the current value is unknown, the change
 *   is treated as risk-raising (fail-safe).
 */
export function validateSetting(
  keyRaw: string,
  valueRaw: string | number | boolean,
  current: Record<string, unknown>,
): ValidateSettingResult {
  const key = resolveSettingKey(keyRaw);
  if (!key) {
    return {
      ok: false,
      error:
        `Unknown setting "${String(keyRaw ?? '').trim()}". ` +
        `Allowed: ${Object.keys(SETTING_SPECS).join(', ')}`,
    };
  }
  const spec = SETTING_SPECS[key];
  const oldValue =
    current?.[key] ??
    spec.aliases.map((a) => current?.[a]).find((v) => v !== undefined);

  let value: unknown;
  let clamped = false;

  if (spec.type === 'enum') {
    const raw = String(valueRaw ?? '')
      .trim()
      .toLowerCase()
      .replace(/[_\s]+/g, '-');
    const normalized = GRADE_MODE_VALUE_ALIASES[raw] ?? raw;
    if (!spec.values?.includes(normalized)) {
      return {
        ok: false,
        error: `${spec.label} must be one of: ${(spec.values ?? []).join(', ')} (got "${String(valueRaw)}")`,
      };
    }
    value = normalized;
  } else if (spec.type === 'bool') {
    if (typeof valueRaw === 'boolean') {
      value = valueRaw;
    } else {
      const raw = String(valueRaw ?? '').trim().toLowerCase();
      if (!(raw in BOOL_VALUES)) {
        return {
          ok: false,
          error: `${spec.label} must be true/false (on/off, yes/no, 1/0 also accepted; got "${String(valueRaw)}")`,
        };
      }
      value = BOOL_VALUES[raw];
    }
  } else {
    const parsed =
      typeof valueRaw === 'number'
        ? valueRaw
        : Number(String(valueRaw ?? '').trim().replace(/%$/, ''));
    if (!Number.isFinite(parsed)) {
      return {
        ok: false,
        error: `${spec.label} must be a number (got "${String(valueRaw)}")`,
      };
    }
    if (spec.type === 'int' && !Number.isInteger(parsed)) {
      return {
        ok: false,
        error: `${spec.label} must be a whole number (got "${String(valueRaw)}")`,
      };
    }
    let v = parsed;
    if (spec.min !== undefined && v < spec.min) {
      v = spec.min;
      clamped = true;
    }
    if (spec.max !== undefined && v > spec.max) {
      v = spec.max;
      clamped = true;
    }
    value = v;
  }

  const riskRaising =
    oldValue === undefined ? true : spec.riskRaisingWhen(oldValue, value);

  return { ok: true, key, value, oldValue, riskRaising, label: spec.label, clamped };
}

/* ------------------------------------------------------------------ */
/* Price alerts                                                        */
/* ------------------------------------------------------------------ */

export type AlertDirection = 'above' | 'below';

export interface PriceAlert {
  id: string;
  symbol: string;
  direction: AlertDirection;
  price: number;
  chatId: string;
  createdAt: number;
  triggeredAt?: number;
}

export interface AddAlertInput {
  symbol: string;
  direction: AlertDirection;
  price: number;
  chatId: string | number;
}

/**
 * Price alerts with optional JSON-file persistence. Alerts fire exactly
 * once: checkPrices marks them triggered, removes them from the active
 * set, persists, and returns them for notification.
 */
export class AlertStore {
  private alerts: PriceAlert[] = [];

  constructor(private readonly filePath?: string) {
    this.load();
  }

  add(input: AddAlertInput, now: number = Date.now()): PriceAlert {
    let id = crypto.randomBytes(4).toString('hex'); // 8 hex chars
    while (this.alerts.some((a) => a.id === id)) {
      id = crypto.randomBytes(4).toString('hex');
    }
    const alert: PriceAlert = {
      id,
      symbol: normalizeSymbol(input.symbol),
      direction: input.direction,
      price: input.price,
      chatId: String(input.chatId),
      createdAt: now,
    };
    this.alerts.push(alert);
    this.persist();
    return { ...alert };
  }

  list(chatId?: string | number): PriceAlert[] {
    const all =
      chatId === undefined
        ? this.alerts
        : this.alerts.filter((a) => a.chatId === String(chatId));
    return all.map((a) => ({ ...a }));
  }

  /** Remove by id. When chatId is given, only that chat's alert can be removed. */
  remove(id: string, chatId?: string | number): boolean {
    const idx = this.alerts.findIndex(
      (a) =>
        a.id === String(id ?? '').trim().toLowerCase() &&
        (chatId === undefined || a.chatId === String(chatId)),
    );
    if (idx < 0) return false;
    this.alerts.splice(idx, 1);
    this.persist();
    return true;
  }

  /**
   * Check active alerts against current prices. Returns the alerts that
   * triggered (above: price >= target; below: price <= target), removing
   * them so each fires once. Symbols are matched case-insensitively.
   */
  /** Triggered alerts WITHOUT removing them (delivery-confirmed removal). */
  peekTriggered(
    priceBySymbol: Record<string, number>,
    now: number = Date.now(),
  ): PriceAlert[] {
    const prices = new Map<string, number>();
    for (const [symbol, price] of Object.entries(priceBySymbol ?? {})) {
      if (Number.isFinite(price)) prices.set(normalizeSymbol(symbol), price);
    }
    const triggered: PriceAlert[] = [];
    for (const alert of this.alerts) {
      const price = prices.get(alert.symbol);
      const hit =
        price !== undefined &&
        (alert.direction === 'above' ? price >= alert.price : price <= alert.price);
      if (hit) triggered.push({ ...alert, triggeredAt: now });
    }
    return triggered;
  }

  checkPrices(
    priceBySymbol: Record<string, number>,
    now: number = Date.now(),
  ): PriceAlert[] {
    const triggered = this.peekTriggered(priceBySymbol, now);
    if (triggered.length > 0) {
      const ids = new Set(triggered.map((a) => a.id));
      this.alerts = this.alerts.filter((a) => !ids.has(a.id));
      this.persist();
    }
    return triggered;
  }

  private load(): void {
    if (!this.filePath) return;
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      const list = Array.isArray(parsed)
        ? parsed
        : (parsed as { alerts?: unknown })?.alerts;
      if (Array.isArray(list)) {
        this.alerts = list.filter(isPriceAlert);
      }
    } catch {
      this.alerts = []; // missing/corrupt file: start empty, never throw
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ alerts: this.alerts }, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Persistence failure must not break alert handling in-memory.
    }
  }
}

function isPriceAlert(v: unknown): v is PriceAlert {
  if (!v || typeof v !== 'object') return false;
  const a = v as Record<string, unknown>;
  return (
    typeof a.id === 'string' &&
    typeof a.symbol === 'string' &&
    (a.direction === 'above' || a.direction === 'below') &&
    typeof a.price === 'number' &&
    Number.isFinite(a.price) &&
    typeof a.chatId === 'string' &&
    typeof a.createdAt === 'number'
  );
}

function normalizeSymbol(symbol: string): string {
  return String(symbol ?? '').trim().toUpperCase();
}

export type ParseAlertResult =
  | { symbol: string; direction: AlertDirection; price: number }
  | { error: string };

const ALERT_USAGE =
  'Usage: /alert <symbol> <above|below> <price>  e.g. /alert BTC above 100000';

/**
 * Parse alert arguments. Accepts:
 *   BTC above 100000 | BTC/USDT below 90000 | BTC >= 100000 | ETH <= 2500
 *   BTC > 100k | SOL under 150 | XAU over 2400.5
 * Price may carry $ , thousands separators, and k/m suffixes.
 */
export function parseAlertArgs(args: string[]): ParseAlertResult {
  const text = (args ?? []).join(' ').trim();
  const match = text.match(
    /^([A-Za-z0-9][A-Za-z0-9/_-]*)\s*(>=|<=|>|<|above|below|over|under)\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*([km])?$/i,
  );
  if (!match) return { error: ALERT_USAGE };
  const [, symbolRaw, opRaw, priceRaw, suffix] = match;
  const op = opRaw.toLowerCase();
  const direction: AlertDirection =
    op === 'above' || op === 'over' || op === '>' || op === '>=' ? 'above' : 'below';
  let price = Number(priceRaw.replace(/,/g, ''));
  if (suffix?.toLowerCase() === 'k') price *= 1_000;
  if (suffix?.toLowerCase() === 'm') price *= 1_000_000;
  if (!Number.isFinite(price) || price <= 0) {
    return { error: `Alert price must be a positive number. ${ALERT_USAGE}` };
  }
  return { symbol: normalizeSymbol(symbolRaw), direction, price };
}

/* ------------------------------------------------------------------ */
/* Keyboards                                                           */
/* ------------------------------------------------------------------ */

export interface InlineKeyboardButton {
  text: string;
  callback_data: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

/** User-facing error text: network/feed failures become plain language,
 * never raw TLS/socket/stack text in chat. Detail stays in audit logs. */
export function friendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'unknown error');
  if (/ssl|tls|certificate|econn|etimedout|enotfound|eai_again|fetch failed|network|socket|aborted|timeout|timed out|429|502|503|504/i.test(raw)) {
    return 'feed/network unavailable — try again shortly';
  }
  const clean = sanitizeForLog(raw, 140);
  return clean || 'unknown error';
}

function cmdButton(text: string, command: string): InlineKeyboardButton {
  // callback_data stays well under Telegram's 64-byte limit.
  return { text, callback_data: `cmd:/${command}` };
}

/** Main control menu. Buttons emit `cmd:/<command>` callback data. */
export function mainMenuKeyboard(): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [cmdButton('📊 Status', 'status'), cmdButton('📌 Positions', 'positions'), cmdButton('💰 PnL', 'pnl')],
      [cmdButton('🔍 Scan', 'scan'), cmdButton('🎯 Grade', 'grade'), cmdButton('📈 Expectancy', 'expectancy')],
      [cmdButton('⚙️ Settings', 'settings'), cmdButton('🔔 Alerts', 'alerts'), cmdButton('❓ Help', 'help')],
      [cmdButton('⏸ Pause', 'pause'), cmdButton('▶️ Resume', 'resume'), cmdButton('♻️ Reset', 'resetbreakers')],
      [cmdButton('🛑 Kill', 'kill')],
    ],
  };
}

/** Compact footer attached to replies that would otherwise be dead ends
 * on mobile (callback edits replace the menu message, keyboard included). */
export function footerKeyboard(): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [cmdButton('🎛️ Menu', 'menu'), cmdButton('📊 Status', 'status'), cmdButton('📌 Positions', 'positions'), cmdButton('🔍 Scan', 'scan')],
    ],
  };
}

/** Confirm/Cancel keyboard bound to a ConfirmationStore token. */
export function confirmKeyboard(token: string): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: '✅ Confirm', callback_data: `confirm:${token}` },
        { text: '✖ Cancel', callback_data: `cancel:${token}` },
      ],
    ],
  };
}

/* ------------------------------------------------------------------ */
/* Bot command registry (setMyCommands)                                */
/* ------------------------------------------------------------------ */

export interface BotCommand {
  command: string;
  description: string;
}

/** Every bot command, for Telegram setMyCommands. Names are lowercase, no slash. */
export const BOT_COMMANDS: BotCommand[] = [
  { command: 'menu', description: 'Open the control menu' },
  { command: 'help', description: 'Show all commands and usage' },
  { command: 'status', description: 'Bot status, mode, and current signal' },
  { command: 'health', description: 'System health: feeds, engine, errors' },
  { command: 'parity', description: 'TradingView symbol parity check' },
  { command: 'feed', description: 'Market data feed status' },
  { command: 'logs', description: 'Recent bot log lines' },
  { command: 'rules', description: 'Show the trading rules' },
  { command: 'version', description: 'Bot version and build info' },
  { command: 'pause', description: 'Pause new entries (positions stay open)' },
  { command: 'resume', description: 'Resume trading after a pause' },
  { command: 'kill', description: 'Kill switch: halt trading immediately' },
  { command: 'resetbreakers', description: 'Reset tripped circuit breakers' },
  { command: 'flatten', description: 'Close all open positions' },
  { command: 'close', description: 'Close one position: /close <symbol>' },
  { command: 'closeall', description: 'Close every open position' },
  { command: 'pending', description: 'List pending retest/limit entries' },
  { command: 'cancelpending', description: 'Cancel pending entries' },
  { command: 'positions', description: 'Open positions with live PnL' },
  { command: 'pnl', description: 'Realized and unrealized PnL summary' },
  { command: 'trades', description: 'Recent closed trades' },
  { command: 'balance', description: 'Account balance and equity' },
  { command: 'report', description: 'Full performance report' },
  { command: 'price', description: 'Current price: /price <symbol>' },
  { command: 'scan', description: 'Scan watchlist for setups now' },
  { command: 'grade', description: 'Current setup grade (A+/A/B/C)' },
  { command: 'analysis', description: 'Deep analysis: /analysis <symbol>' },
  { command: 'council', description: 'Latest agent council verdict' },
  { command: 'watchlist', description: 'Show the watchlist' },
  { command: 'addwatch', description: 'Add to watchlist: /addwatch <symbol>' },
  { command: 'removewatch', description: 'Remove from watchlist: /removewatch <symbol>' },
  { command: 'premarket', description: 'Pre-market briefing' },
  { command: 'predict', description: 'Price predictions summary' },
  { command: 'expectancy', description: 'Expectancy and grade performance stats' },
  { command: 'shadow', description: 'Shadow journal: skipped-trade outcomes' },
  { command: 'backtest', description: 'Run a backtest: /backtest <symbol> <tf>' },
  { command: 'settings', description: 'Show current risk/strategy settings' },
  { command: 'set', description: 'Change a setting: /set <key> <value>' },
  { command: 'strategy', description: 'Active strategy details' },
  { command: 'alert', description: 'Price alert: /alert BTC above 100000' },
  { command: 'alerts', description: 'List your active price alerts' },
  { command: 'delalert', description: 'Delete an alert: /delalert <id>' },
  { command: 'ask', description: 'Ask the analyst: /ask <question>' },
  { command: 'clear', description: 'Clear chat history with the analyst' },
];
