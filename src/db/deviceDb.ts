import fs from 'fs';
import path from 'path';
import { writeJsonAtomic } from '../utils/logger';

export const ALLOWED_DB_FILES = [
  'paper_state.json',
  'trade_journal.jsonl',
  'telegram_config.json',
  'ai_config.json',
  'system.log.jsonl'
] as const;

export type AllowedDbFile = (typeof ALLOWED_DB_FILES)[number];

export interface DeviceDbBundle {
  version: 1;
  updatedAt: number;
  files: Partial<Record<AllowedDbFile, string>>;
}

export function isAllowedDbFile(name: string): name is AllowedDbFile {
  return (ALLOWED_DB_FILES as readonly string[]).includes(name);
}

export function exportDataDirBundle(dataDir: string): DeviceDbBundle {
  const files: Partial<Record<AllowedDbFile, string>> = {};
  for (const name of ALLOWED_DB_FILES) {
    const filePath = path.join(dataDir, name);
    try {
      if (fs.existsSync(filePath)) {
        files[name] = fs.readFileSync(filePath, 'utf-8');
      }
    } catch {
      // Skip unreadable file
    }
  }
  return {
    version: 1,
    updatedAt: Date.now(),
    files
  };
}

export function importDataDirBundle(dataDir: string, bundle: Partial<DeviceDbBundle>): string[] {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  const written: string[] = [];
  const files = bundle?.files || {};
  for (const [name, content] of Object.entries(files)) {
    if (!isAllowedDbFile(name) || typeof content !== 'string') continue;
    const target = path.join(dataDir, name);
    if (name.endsWith('.json')) {
      try {
        const parsed = JSON.parse(content);
        writeJsonAtomic(target, parsed);
        written.push(name);
      } catch {
        // Ignore invalid JSON payload
      }
    } else {
      const tmpPath = `${target}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, content, 'utf-8');
      try {
        fs.renameSync(tmpPath, target);
      } catch {
        fs.writeFileSync(target, content, 'utf-8');
        if (fs.existsSync(tmpPath)) {
          try { fs.unlinkSync(tmpPath); } catch {}
        }
      }
      written.push(name);
    }
  }
  return written;
}

export function summarizePaperStateText(raw?: string): {
  tradesCount: number;
  positionsCount: number;
  lastTickAt: number;
  equity: number;
} {
  if (!raw) return { tradesCount: 0, positionsCount: 0, lastTickAt: 0, equity: 0 };
  try {
    const s = JSON.parse(raw);
    return {
      tradesCount: Array.isArray(s.trades) ? s.trades.length : 0,
      positionsCount: Array.isArray(s.positions) ? s.positions.length : 0,
      lastTickAt: Number(s.lastTickAt || 0),
      equity: Number(s.equity || 0)
    };
  } catch {
    return { tradesCount: 0, positionsCount: 0, lastTickAt: 0, equity: 0 };
  }
}

export class RemoteDbClient {
  private baseUrl: string;
  private secret: string;
  private pendingJson = new Map<AllowedDbFile, string>();
  private flushTimer: NodeJS.Timeout | null = null;
  private isFlushing = false;
  private appendQueue: Array<{ name: AllowedDbFile; line: string }> = [];
  private lastSyncAt = 0;
  private lastError: string | null = null;

  constructor(baseUrl: string, secret = '') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.secret = secret;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.secret) {
      h['Authorization'] = `Bearer ${this.secret}`;
    }
    return h;
  }

  getStatus() {
    return {
      configured: Boolean(this.baseUrl),
      baseUrl: this.baseUrl,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
      queuedFiles: this.pendingJson.size,
      queuedAppends: this.appendQueue.length
    };
  }

  async pullToLocal(dataDir: string, timeoutMs = 5000): Promise<{ ok: boolean; imported: string[]; error?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/db/bundle`, {
        headers: this.headers(),
        signal: controller.signal
      });
      if (!res.ok) {
        const err = `Remote DB HTTP ${res.status}`;
        this.lastError = err;
        return { ok: false, imported: [], error: err };
      }
      const bundle = (await res.json()) as DeviceDbBundle;
      const imported = importDataDirBundle(dataDir, bundle);
      this.lastSyncAt = Date.now();
      this.lastError = null;
      return { ok: true, imported };
    } catch (err: any) {
      const msg = err?.message || 'Remote DB unreachable';
      this.lastError = msg;
      return { ok: false, imported: [], error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  queueFileWrite(filePath: string, content: string): void {
    const name = path.basename(filePath);
    if (!isAllowedDbFile(name)) return;
    this.pendingJson.set(name, content);
    this.scheduleFlush();
  }

  queueAppendLine(filePath: string, line: string): void {
    const name = path.basename(filePath);
    if (!isAllowedDbFile(name)) return;
    this.appendQueue.push({ name, line });
    if (this.appendQueue.length > 200) {
      this.appendQueue.splice(0, this.appendQueue.length - 200);
    }
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, 800);
    this.flushTimer.unref?.();
  }

  async flush(): Promise<void> {
    if (this.isFlushing) return;
    this.isFlushing = true;
    try {
      const entries = [...this.pendingJson.entries()];
      this.pendingJson.clear();
      for (const [name, content] of entries) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5000);
          const res = await fetch(`${this.baseUrl}/db/file/${encodeURIComponent(name)}`, {
            method: 'PUT',
            headers: this.headers(),
            body: JSON.stringify({ content }),
            signal: controller.signal
          });
          clearTimeout(timer);
          if (!res.ok) {
            this.lastError = `Remote DB PUT ${name} HTTP ${res.status}`;
            this.pendingJson.set(name, content);
          } else {
            this.lastSyncAt = Date.now();
            this.lastError = null;
          }
        } catch (err: any) {
          this.lastError = err?.message || `Remote DB PUT ${name} failed`;
          this.pendingJson.set(name, content);
        }
      }

      const appends = this.appendQueue.splice(0, 50);
      for (const item of appends) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5000);
          const res = await fetch(`${this.baseUrl}/db/append/${encodeURIComponent(item.name)}`, {
            method: 'POST',
            headers: this.headers(),
            body: JSON.stringify({ line: item.line }),
            signal: controller.signal
          });
          clearTimeout(timer);
          if (!res.ok) {
            this.lastError = `Remote DB APPEND ${item.name} HTTP ${res.status}`;
          } else {
            this.lastSyncAt = Date.now();
            this.lastError = null;
          }
        } catch (err: any) {
          this.lastError = err?.message || `Remote DB APPEND ${item.name} failed`;
        }
      }
    } finally {
      this.isFlushing = false;
    }
  }
}
