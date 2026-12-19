import fs from 'fs';
import path from 'path';
import { getNifty50Constituents, updateConstituentWeightsFromNse } from './catalog';
import { indianDataService } from './dataService';
import { ConstituentDefinition, UniverseRevision } from './types';

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');

export interface UniverseSyncResult {
  synced: boolean;
  source: 'NSE_OFFICIAL' | 'CATALOG_FALLBACK';
  constituentCount: number;
  totalWeightPct: number;
  revisionsRecorded: number;
  updatedAt: number;
}

export class NiftyUniverseManager {
  private revisions: UniverseRevision[] = [];
  private historyPath = path.join(DATA_DIR, 'nifty_universe_history.json');
  private lastSyncedAt = 0;

  constructor() {
    this.loadHistory();
  }

  private loadHistory(): void {
    try {
      if (fs.existsSync(this.historyPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
        if (Array.isArray(parsed?.revisions)) {
          this.revisions = parsed.revisions;
        }
      }
    } catch {
      this.revisions = [];
    }
  }

  private persistHistory(): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const tmp = `${this.historyPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({ updatedAt: Date.now(), revisions: this.revisions.slice(-2000) }, null, 2),
        'utf8'
      );
      fs.renameSync(tmp, this.historyPath);
    } catch {
      // non-fatal
    }
  }

  getActiveUniverse(): ConstituentDefinition[] {
    return getNifty50Constituents();
  }

  getRevisions(): UniverseRevision[] {
    return [...this.revisions];
  }

  recordRevision(rev: UniverseRevision): void {
    const exists = this.revisions.some(
      r =>
        r.effectiveDate === rev.effectiveDate &&
        r.symbol === rev.symbol &&
        r.action === rev.action &&
        Math.abs(r.newWeight - rev.newWeight) < 0.001
    );
    if (!exists) {
      this.revisions.push(rev);
      this.revisions.sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
      this.persistHistory();
    }
  }

  /**
   * Reconstructs the NIFTY 50 constituent universe & weights as of a historical date (YYYY-MM-DD)
   * by reversing revisions that took effect strictly after `asOfDate`.
   * Prevents survivorship bias in historical replays and walk-forward backtests.
   */
  getUniverseAsOf(asOfDate: string): ConstituentDefinition[] {
    const map = new Map<string, ConstituentDefinition>(
      this.getActiveUniverse().map(c => [c.symbol, { ...c }])
    );

    const futureRevisions = this.revisions
      .filter(r => r.effectiveDate > asOfDate)
      .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate));

    for (const rev of futureRevisions) {
      if (rev.action === 'ADD') {
        map.delete(rev.symbol);
      } else if (rev.action === 'REMOVE') {
        map.set(rev.symbol, {
          symbol: rev.symbol,
          nseTicker: `${rev.symbol}.NS`,
          bseTicker: `${rev.symbol}.BO`,
          name: rev.name || rev.symbol,
          sector: rev.sector || 'Other',
          industry: 'Equity',
          niftyWeight: rev.previousWeight ?? rev.newWeight
        });
      } else if (rev.action === 'WEIGHT_REVISION') {
        const existing = map.get(rev.symbol);
        if (existing && rev.previousWeight != null) {
          existing.niftyWeight = rev.previousWeight;
        }
      }
    }

    return Array.from(map.values()).filter(c => c.niftyWeight > 0);
  }

  /**
   * Syncs active NIFTY 50 constituents & free-float weights from NSE official API,
   * recording any membership or weight changes with today's effective date.
   */
  async syncFromLiveFeed(force = false): Promise<UniverseSyncResult> {
    if (!force && this.lastSyncedAt > 0 && Date.now() - this.lastSyncedAt < 5 * 60_000) {
      const current = this.getActiveUniverse();
      return {
        synced: true,
        source: 'NSE_OFFICIAL',
        constituentCount: current.length,
        totalWeightPct: Number(current.reduce((s, c) => s + c.niftyWeight, 0).toFixed(2)),
        revisionsRecorded: 0,
        updatedAt: this.lastSyncedAt
      };
    }

    const beforeMap = new Map(this.getActiveUniverse().map(c => [c.symbol, c]));
    const nsePayload = await indianDataService.fetchNseJson<{
      data?: Array<{ symbol: string; ffmc?: number; meta?: { companyName?: string; industry?: string } }>;
    }>('/api/equity-stockIndices?index=NIFTY%2050', 60_000);

    let revisionsRecorded = 0;
    const today = new Date().toISOString().slice(0, 10);

    if (nsePayload?.data && Array.isArray(nsePayload.data) && nsePayload.data.length > 10) {
      const stockRows = nsePayload.data.filter(r => r.symbol && !r.symbol.includes('NIFTY') && Number(r.ffmc) > 0);
      if (stockRows.length >= 20) {
        updateConstituentWeightsFromNse('NIFTY50', stockRows);
        const afterList = this.getActiveUniverse();
        const afterMap = new Map(afterList.map(c => [c.symbol, c]));

        for (const [sym, after] of afterMap.entries()) {
          const prev = beforeMap.get(sym);
          if (!prev) {
            this.recordRevision({
              effectiveDate: today,
              action: 'ADD',
              symbol: sym,
              name: after.name,
              sector: after.sector,
              previousWeight: 0,
              newWeight: after.niftyWeight,
              reason: 'NSE live constituent sync'
            });
            revisionsRecorded++;
          } else if (Math.abs(prev.niftyWeight - after.niftyWeight) >= 0.05) {
            this.recordRevision({
              effectiveDate: today,
              action: 'WEIGHT_REVISION',
              symbol: sym,
              previousWeight: prev.niftyWeight,
              newWeight: after.niftyWeight,
              reason: 'Free-float weight revision'
            });
            revisionsRecorded++;
          }
        }

        for (const [sym, prev] of beforeMap.entries()) {
          if (!afterMap.has(sym)) {
            this.recordRevision({
              effectiveDate: today,
              action: 'REMOVE',
              symbol: sym,
              name: prev.name,
              sector: prev.sector,
              previousWeight: prev.niftyWeight,
              newWeight: 0,
              reason: 'Removed from NSE NIFTY 50'
            });
            revisionsRecorded++;
          }
        }

        this.lastSyncedAt = Date.now();
        return {
          synced: true,
          source: 'NSE_OFFICIAL',
          constituentCount: afterList.length,
          totalWeightPct: Number(afterList.reduce((s, c) => s + c.niftyWeight, 0).toFixed(2)),
          revisionsRecorded,
          updatedAt: this.lastSyncedAt
        };
      }
    }

    const fallback = this.getActiveUniverse();
    return {
      synced: false,
      source: 'CATALOG_FALLBACK',
      constituentCount: fallback.length,
      totalWeightPct: Number(fallback.reduce((s, c) => s + c.niftyWeight, 0).toFixed(2)),
      revisionsRecorded: 0,
      updatedAt: Date.now()
    };
  }
}

export const niftyUniverseManager = new NiftyUniverseManager();
