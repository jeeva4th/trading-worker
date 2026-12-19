import fs from 'fs';
import path from 'path';
import { IndianMarketAlert, NiftyIntelligenceSnapshot } from './types';

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDir();
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function appendJsonl(filePath: string, record: unknown): void {
  ensureDir();
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, 'utf8');
}

export class IndianIntelligenceStore {
  private alertsPath = path.join(DATA_DIR, 'india_alerts.jsonl');
  private auditPath = path.join(DATA_DIR, 'india_audit.jsonl');
  private watchlistPath = path.join(DATA_DIR, 'india_watchlist.json');
  private niftySnapshotsPath = path.join(DATA_DIR, 'nifty_intelligence_snapshots.jsonl');

  appendAlert(alert: IndianMarketAlert): void {
    try {
      appendJsonl(this.alertsPath, alert);
    } catch {
      // non-fatal
    }
  }

  getRecentAlerts(limit = 50): IndianMarketAlert[] {
    try {
      if (!fs.existsSync(this.alertsPath)) return [];
      const lines = fs.readFileSync(this.alertsPath, 'utf8').trim().split('\n').filter(Boolean);
      return lines
        .slice(-limit)
        .reverse()
        .map(line => JSON.parse(line) as IndianMarketAlert);
    } catch {
      return [];
    }
  }

  appendAudit(entry: { timestamp: number; module: string; action: string; detail: string; source?: string }): void {
    try {
      appendJsonl(this.auditPath, entry);
    } catch {
      // non-fatal
    }
  }

  getAuditLog(limit = 60): Array<{ timestamp: number; module: string; action: string; detail: string; source?: string }> {
    try {
      if (!fs.existsSync(this.auditPath)) return [];
      const lines = fs.readFileSync(this.auditPath, 'utf8').trim().split('\n').filter(Boolean);
      return lines
        .slice(-limit)
        .reverse()
        .map(line => JSON.parse(line));
    } catch {
      return [];
    }
  }

  getWatchlist(): string[] {
    try {
      if (!fs.existsSync(this.watchlistPath)) {
        return ['NIFTY50', 'BANKNIFTY', 'SENSEX', 'HDFCBANK', 'RELIANCE', 'ICICIBANK', 'INFY', 'TCS', 'SBIN'];
      }
      const parsed = JSON.parse(fs.readFileSync(this.watchlistPath, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return ['NIFTY50', 'BANKNIFTY', 'SENSEX', 'HDFCBANK', 'RELIANCE'];
    }
  }

  saveWatchlist(symbols: string[]): string[] {
    const clean = Array.from(new Set(symbols.map(s => String(s).trim().toUpperCase()).filter(Boolean))).slice(0, 40);
    writeJsonAtomic(this.watchlistPath, clean);
    return clean;
  }

  appendNiftySnapshot(snapshot: NiftyIntelligenceSnapshot): void {
    try {
      appendJsonl(this.niftySnapshotsPath, snapshot);
    } catch {
      // non-fatal
    }
  }

  getNiftySnapshots(limit = 50, datePrefix?: string): NiftyIntelligenceSnapshot[] {
    try {
      if (!fs.existsSync(this.niftySnapshotsPath)) return [];
      const lines = fs.readFileSync(this.niftySnapshotsPath, 'utf8').trim().split('\n').filter(Boolean);
      let parsed = lines.map(line => JSON.parse(line) as NiftyIntelligenceSnapshot);
      if (datePrefix) {
        parsed = parsed.filter(s => new Date(s.timestamp).toISOString().startsWith(datePrefix));
      }
      return parsed.slice(-limit).reverse();
    } catch {
      return [];
    }
  }
}

export const indiaStore = new IndianIntelligenceStore();
