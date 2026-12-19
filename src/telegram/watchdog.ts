import { InlineKeyboard } from 'grammy';
import { CommandCenterDeps } from './types';

export interface WatchdogStatus {
  healthy: boolean;
  stallDetected: boolean;
  heapMb: number;
  lastTickAgeMs: number;
  lastAlertAt: number | null;
}

/**
 * Dead-Man's Switch & System Health Watchdog:
 * Monitors worker tick heartbeat & server heap, firing CRITICAL Telegram alerts
 * with [Restart Worker] and [Flatten All] buttons if data stalls > 60s.
 */
export class SystemHealthWatchdog {
  private timer: NodeJS.Timeout | null = null;
  private lastAlertAt: number | null = null;
  private stallDetected = false;

  constructor(
    private deps: CommandCenterDeps,
    private sendCriticalAlert: (html: string, kb: InlineKeyboard) => Promise<void>,
    private stallThresholdMs = 60_000
  ) {}

  start(intervalMs = 20_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.check();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus(now = Date.now()): WatchdogStatus {
    const st = this.deps.getState();
    const heapMb = Math.round(process.memoryUsage().heapUsed / (1024 * 1024));
    const lastTickAgeMs = st.lastTickAt ? Math.max(0, now - st.lastTickAt) : 0;
    return {
      healthy: !this.stallDetected,
      stallDetected: this.stallDetected,
      heapMb,
      lastTickAgeMs,
      lastAlertAt: this.lastAlertAt
    };
  }

  async check(now = Date.now()): Promise<void> {
    const st = this.deps.getState();
    if (!st.running || st.paused || !st.lastTickAt) {
      this.stallDetected = false;
      return;
    }

    const ageMs = now - st.lastTickAt;
    if (ageMs > this.stallThresholdMs) {
      this.stallDetected = true;
      if (!this.lastAlertAt || now - this.lastAlertAt > 5 * 60_000) {
        this.lastAlertAt = now;
        const kb = new InlineKeyboard()
          .text('🔄 Restart Worker', 'wrk:start')
          .text('🚨 Flatten All', 'ask:CLOSE_ALL');
        const html = [
          `🚨 <b>CRITICAL: FEED / WORKER HEARTBEAT STALL</b>`,
          `<pre>No tick received for ${Math.round(ageMs / 1000)}s (threshold ${Math.round(this.stallThresholdMs / 1000)}s)\nOpen Positions: ${st.positions.length}\nHeap Used: ${Math.round(process.memoryUsage().heapUsed / 1048576)} MB</pre>`
        ].join('\n');
        await this.sendCriticalAlert(html, kb).catch(() => {});
      }
    } else {
      this.stallDetected = false;
    }
  }
}
