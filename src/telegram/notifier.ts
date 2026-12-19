import { NotificationTier } from './types';

export interface QuietHoursConfig {
  enabled: boolean;
  quietStartIst: string; // e.g. "23:00"
  quietEndIst: string;   // e.g. "07:00"
  debugEnabled: boolean;
}

export interface QueuedNotification {
  tier: NotificationTier;
  dedupKey?: string;
  sendFn: (silent: boolean) => Promise<void>;
}

function parseHm(hm: string): number {
  const [h, m] = (hm || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export function isWithinIstQuietHours(startHm: string, endHm: string, nowMs = Date.now()): boolean {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const parts = fmt.format(new Date(nowMs)).split(':');
  const curMins = Number(parts[0]) * 60 + Number(parts[1]);
  const start = parseHm(startHm);
  const end = parseHm(endHm);
  if (start === end) return false;
  if (start < end) return curMins >= start && curMins < end;
  return curMins >= start || curMins < end; // wraps midnight e.g. 23:00 -> 07:00
}

/**
 * 4-Tier Notification Priority & Quiet-Hours Router:
 * - CRITICAL: always rings immediately (ignores quiet hours)
 * - ACTIONABLE: HITL approval cards (rings with buttons)
 * - INFO: silent/grouped, suppressed during IST quiet hours
 * - DEBUG: suppressed unless explicitly enabled
 */
export class TieredTelegramRouter {
  private dedupMap = new Map<string, number>();
  private queue: QueuedNotification[] = [];
  private flushing = false;
  private config: QuietHoursConfig;

  constructor(config: Partial<QuietHoursConfig> = {}) {
    this.config = {
      enabled: true,
      quietStartIst: '23:00',
      quietEndIst: '07:00',
      debugEnabled: false,
      ...config
    };
  }

  updateConfig(patch: Partial<QuietHoursConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  getConfig(): QuietHoursConfig {
    return { ...this.config };
  }

  shouldDeliver(tier: NotificationTier, dedupKey?: string, dedupWindowMs = 60_000, now = Date.now()): {
    deliver: boolean;
    silent: boolean;
    reason?: string;
  } {
    if (tier === 'DEBUG' && !this.config.debugEnabled) {
      return { deliver: false, silent: true, reason: 'DEBUG suppressed' };
    }
    if (dedupKey) {
      const prev = this.dedupMap.get(dedupKey);
      if (prev && now - prev < dedupWindowMs) {
        return { deliver: false, silent: true, reason: 'Deduplicated' };
      }
      this.dedupMap.set(dedupKey, now);
    }
    if (tier === 'INFO' && this.config.enabled && isWithinIstQuietHours(this.config.quietStartIst, this.config.quietEndIst, now)) {
      return { deliver: false, silent: true, reason: 'Suppressed during IST Quiet Hours' };
    }
    const silent = tier === 'INFO' || tier === 'DEBUG';
    return { deliver: true, silent };
  }

  enqueue(item: QueuedNotification, dedupWindowMs = 60_000): boolean {
    const check = this.shouldDeliver(item.tier, item.dedupKey, dedupWindowMs);
    if (!check.deliver) return false;
    this.queue.push(item);
    void this.flush(check.silent);
    return true;
  }

  private async flush(defaultSilent: boolean): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (this.queue.length > 0) {
        const next = this.queue.shift()!;
        const silent = next.tier === 'INFO' || next.tier === 'DEBUG' ? true : defaultSilent;
        await next.sendFn(silent).catch(() => {});
        // Respect Telegram ~25 msgs/sec global limit
        if (this.queue.length > 0) {
          await new Promise(r => setTimeout(r, 80));
        }
      }
    } finally {
      this.flushing = false;
    }
  }
}
