import { getMarketSessionStatus } from '../intelligence/marketRegime';
import { analyzeMarketBreadth } from './breadthEngine';
import { calculateIndexContribution } from './contributionEngine';
import { indianDataService } from './dataService';
import { indiaStore } from './db';
import { analyzeSectorRotation } from './sectorRotation';
import { analyzeIndianTechnicals } from './technicalEngine';
import { IndianMarketAlert } from './types';

export interface MonitorThresholds {
  vixSpikeLevel: number;
  constituentMovePct: number;
  sectorSpreadPct: number;
  rvolExpansion: number;
}

const DEFAULT_THRESHOLDS: MonitorThresholds = {
  vixSpikeLevel: 20,
  constituentMovePct: 3.0,
  sectorSpreadPct: 1.5,
  rvolExpansion: 1.8
};

export class IndianAutonomousMonitor {
  private thresholds: MonitorThresholds = { ...DEFAULT_THRESHOLDS };
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  getThresholds(): MonitorThresholds {
    return { ...this.thresholds };
  }

  updateThresholds(next: Partial<MonitorThresholds>): MonitorThresholds {
    this.thresholds = {
      vixSpikeLevel: Number(next.vixSpikeLevel ?? this.thresholds.vixSpikeLevel),
      constituentMovePct: Number(next.constituentMovePct ?? this.thresholds.constituentMovePct),
      sectorSpreadPct: Number(next.sectorSpreadPct ?? this.thresholds.sectorSpreadPct),
      rvolExpansion: Number(next.rvolExpansion ?? this.thresholds.rvolExpansion)
    };
    return this.getThresholds();
  }

  async runScanCycle(force = false): Promise<IndianMarketAlert[]> {
    const session = getMarketSessionStatus('NIFTY50');
    if (!force && !session.isOpen) {
      return [];
    }

    const alerts: IndianMarketAlert[] = [];
    const now = Date.now();
    const attr = indianDataService.buildAttribution('COMPUTED', session.isOpen ? 'REALTIME' : 'EOD', now, 88);

    const [niftyTech, bnTech, vixQuote, breadth, sectors, contrib] = await Promise.all([
      analyzeIndianTechnicals('NIFTY50', '15m').catch(() => null),
      analyzeIndianTechnicals('BANKNIFTY', '15m').catch(() => null),
      indianDataService.fetchNormalizedQuote('INDIAVIX').catch(() => null),
      analyzeMarketBreadth().catch(() => null),
      analyzeSectorRotation().catch(() => null),
      calculateIndexContribution('NIFTY50').catch(() => null)
    ]);

    if (niftyTech?.priceAction.breakoutState === 'BREAKOUT') {
      alerts.push({
        id: `nifty-bo-${now}`,
        timestamp: now,
        severity: 'WARNING',
        type: 'INDEX_BREAKOUT',
        symbol: 'NIFTY50',
        title: `NIFTY 50 Intraday Breakout above 20-bar High (${niftyTech.lastPrice})`,
        whyItMatters: 'Price cleared recent resistance; verify with market breadth and banking confirmation before chasing.',
        supportingValue: `Price ${niftyTech.lastPrice}, RVOL ${niftyTech.volume.relativeVolume ?? 'N/A'}`,
        attribution: attr
      });
    } else if (niftyTech?.priceAction.breakoutState === 'BREAKDOWN') {
      alerts.push({
        id: `nifty-bd-${now}`,
        timestamp: now,
        severity: 'WARNING',
        type: 'INDEX_BREAKDOWN',
        symbol: 'NIFTY50',
        title: `NIFTY 50 Breakdown below 20-bar Low (${niftyTech.lastPrice})`,
        whyItMatters: 'Downside momentum triggered below recent structure support.',
        supportingValue: `Price ${niftyTech.lastPrice}, RSI ${niftyTech.momentum.rsi14 ?? 'N/A'}`,
        attribution: attr
      });
    }

    if (bnTech?.volume.relativeVolume && bnTech.volume.relativeVolume >= this.thresholds.rvolExpansion) {
      alerts.push({
        id: `bn-vol-${now}`,
        timestamp: now,
        severity: 'INFO',
        type: 'VOLUME_EXPANSION',
        symbol: 'BANKNIFTY',
        title: `BANK NIFTY Volume Expansion (${bnTech.volume.relativeVolume}x RVOL)`,
        whyItMatters: 'Elevated institutional or derivative-hedging activity in banking index.',
        supportingValue: `RVOL ${bnTech.volume.relativeVolume}x`,
        attribution: attr
      });
    }

    if (vixQuote?.price != null && vixQuote.price >= this.thresholds.vixSpikeLevel) {
      alerts.push({
        id: `vix-spike-${now}`,
        timestamp: now,
        severity: 'CRITICAL',
        type: 'VOLATILITY_SPIKE',
        symbol: 'INDIAVIX',
        title: `INDIA VIX Elevated at ${vixQuote.price.toFixed(2)}`,
        whyItMatters: 'Option premiums and intraday stop-hunting risk are elevated; reduce position sizing.',
        supportingValue: `VIX ${vixQuote.price.toFixed(2)} (threshold ${this.thresholds.vixSpikeLevel})`,
        attribution: attr
      });
    }

    if (breadth?.divergenceDetected) {
      alerts.push({
        id: `breadth-div-${now}`,
        timestamp: now,
        severity: 'WARNING',
        type: 'BREADTH_DIVERGENCE',
        symbol: 'NIFTY50',
        title: `Market Breadth Divergence (${breadth.divergenceType})`,
        whyItMatters: breadth.divergenceExplanation,
        supportingValue: `Adv ${breadth.advances} / Dec ${breadth.declines} (${breadth.advancePct}%)`,
        attribution: attr
      });
    }

    if (sectors?.rotationFlows && sectors.rotationFlows.length > 0) {
      const topFlow = sectors.rotationFlows[0];
      if (topFlow.strengthSpreadPct >= this.thresholds.sectorSpreadPct) {
        alerts.push({
          id: `sec-rot-${now}`,
          timestamp: now,
          severity: 'INFO',
          type: 'SECTOR_ROTATION',
          symbol: topFlow.toSector,
          title: `Capital Rotation: ${topFlow.fromSector} -> ${topFlow.toSector} (${topFlow.strengthSpreadPct}% spread)`,
          whyItMatters: topFlow.rationale,
          supportingValue: `${topFlow.strengthSpreadPct}% spread`,
          attribution: attr
        });
      }
    }

    if (contrib) {
      for (const c of contrib.allContributors) {
        if (Math.abs(c.stockChangePercent) >= this.thresholds.constituentMovePct) {
          alerts.push({
            id: `const-${c.symbol}-${now}`,
            timestamp: now,
            severity: 'INFO',
            type: 'UNUSUAL_CONSTITUENT',
            symbol: c.symbol,
            title: `Unusual Move: ${c.symbol} ${c.stockChangePercent >= 0 ? '+' : ''}${c.stockChangePercent}%`,
            whyItMatters: `Weight ${c.weight}% in NIFTY 50, contributing ${c.contributionPercentPoints >= 0 ? '+' : ''}${c.contributionPercentPoints}%pt.`,
            supportingValue: `${c.stockChangePercent}% (Contrib ${c.contributionPercentPoints}%pt)`,
            attribution: attr
          });
        }
      }
    }

    for (const a of alerts.slice(0, 10)) {
      indiaStore.appendAlert(a);
    }
    if (alerts.length > 0) {
      indiaStore.appendAudit({
        timestamp: now,
        module: 'AutonomousMonitor',
        action: 'SCAN_CYCLE',
        detail: `Generated ${alerts.length} alerts`
      });
    }

    return alerts;
  }

  start(intervalMs = 5 * 60_000): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.timer = setInterval(() => {
      this.runScanCycle(false).catch(() => {});
    }, intervalMs);
  }

  stop(): void {
    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const indianMonitor = new IndianAutonomousMonitor();
