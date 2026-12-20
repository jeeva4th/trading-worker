import fs from 'fs';
import path from 'path';

export type LogLevel = 'DEBUG' | 'INFO' | 'SIGNAL' | 'TRADE' | 'RISK' | 'WARN' | 'ERROR';

export interface StructuredLogEntry {
  timestamp: number;
  iso: string;
  level: LogLevel;
  component: string;
  message: string;
  meta?: Record<string, unknown>;
}

export interface PersistMirror {
  onWriteJson(filePath: string, serialized: string): void;
  onAppendLine(filePath: string, line: string): void;
}

let activePersistMirror: PersistMirror | null = null;

export function registerPersistMirror(mirror: PersistMirror | null): void {
  activePersistMirror = mirror;
}

/**
 * Atomically writes JSON to disk using a PID/timestamped temporary file and rename,
 * keeping a `.bak` copy when possible so partial writes never corrupt state.
 */
export function writeJsonAtomic(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const bakPath = `${filePath}.bak`;
  const serialized = JSON.stringify(payload, null, 2);

  fs.writeFileSync(tmpPath, serialized, 'utf-8');
  try {
    if (fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, bakPath);
    }
  } catch {
    // Best-effort backup
  }
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Windows fallback if destination handle is temporarily busy
    try {
      fs.writeFileSync(filePath, serialized, 'utf-8');
    } finally {
      if (fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup failure
        }
      }
    }
  }
  activePersistMirror?.onWriteJson(filePath, serialized);
}

/**
 * Reads JSON from `filePath`, falling back to `filePath.bak` if primary is corrupted.
 */
export function readJsonWithBackup<T>(filePath: string): T | null {
  for (const candidate of [filePath, `${filePath}.bak`]) {
    try {
      if (fs.existsSync(candidate)) {
        const raw = fs.readFileSync(candidate, 'utf-8');
        if (raw.trim().length === 0) continue;
        return JSON.parse(raw) as T;
      }
    } catch {
      // Try next fallback
    }
  }
  return null;
}

/**
 * Appends a single JSON object as a line to a `.jsonl` audit log.
 * Rotates to `<filePath>.1` when the file exceeds `maxBytes` (default 15 MB) to prevent unbounded growth.
 */
export function appendJsonl(filePath: string, record: unknown, maxBytes = 15 * 1024 * 1024): void {
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (maxBytes > 0 && fs.existsSync(filePath)) {
      try {
        const stat = fs.statSync(filePath);
        if (stat.size >= maxBytes) {
          const rotatedPath = `${filePath}.1`;
          if (fs.existsSync(rotatedPath)) {
            fs.unlinkSync(rotatedPath);
          }
          fs.renameSync(filePath, rotatedPath);
        }
      } catch {
        // Best-effort rotation; still append below
      }
    }
    const line = `${JSON.stringify(record)}\n`;
    fs.appendFileSync(filePath, line, 'utf-8');
    activePersistMirror?.onAppendLine(filePath, line);
  } catch {
    // Never crash trading loop on audit log IO hiccup
  }
}

export class StructuredLogger {
  private entries: StructuredLogEntry[] = [];
  private logFilePath: string | null;

  constructor(private component: string, logDir?: string, private maxInMemory = 300) {
    this.logFilePath = logDir ? path.join(logDir, 'system.log.jsonl') : null;
  }

  log(level: LogLevel, message: string, meta?: Record<string, unknown>): StructuredLogEntry {
    const now = Date.now();
    const entry: StructuredLogEntry = {
      timestamp: now,
      iso: new Date(now).toISOString(),
      level,
      component: this.component,
      message,
      meta
    };
    this.entries.unshift(entry);
    if (this.entries.length > this.maxInMemory) {
      this.entries.length = this.maxInMemory;
    }
    if (this.logFilePath && level !== 'DEBUG') {
      appendJsonl(this.logFilePath, entry);
    }
    return entry;
  }

  getRecent(limit = 100): StructuredLogEntry[] {
    return this.entries.slice(0, limit);
  }
}
