import fs from 'fs';
import path from 'path';
import { OrderFlowSnapshot } from '../connectors/orderFlowConnector';
import { TechnicalIndicators } from '../indicators';
import { detectMarketSession } from '../intelligence/marketRegime';
import { MacroNewsSnapshot } from '../news';
import { Candle, StrategyId, TradeSignal } from '../types';

export interface SetupFeatureVector {
  id: string;
  timestamp: number;
  symbol: string;
  timeframe: string;
  strategyId: StrategyId | string;
  side: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  atr: number;
  executed: boolean;
  skipReason: string | null;
  // Price & Structure
  distToVwapAtr: number;
  distToPocAtr: number;
  distToVahAtr: number;
  distToValAtr: number;
  fvgSizeAtr: number;
  sweepWickRatio: number;
  bodyDisplacementRatio: number;
  // Order Flow
  cvdDeltaSlope: number;
  imbalanceRatio: number;
  absorptionFlag: number;
  spreadBps: number;
  // Volatility & Time
  atrPercentile100: number;
  realizedVolRatio: number;
  kaufmanEfficiencyRatio: number;
  sessionCode: number;
  minutesToHighImpactNews: number;
}

function encodeSessionFlag(session: string): number {
  const s = (session || '').toUpperCase();
  if (s.includes('ASIA')) return 0;
  if (s.includes('LONDON')) return 1;
  if (s.includes('NEW_YORK') || s.includes('LDN_NY')) return 2;
  if (s.includes('NSE') || s.includes('BSE')) return 3;
  return 4;
}

function computeKaufmanER(candles: Candle[], period = 10): number {
  if (candles.length <= period) return 0.5;
  const slice = candles.slice(-period - 1);
  const netChange = Math.abs(slice[slice.length - 1].close - slice[0].close);
  let sumAbs = 0;
  for (let i = 1; i < slice.length; i++) {
    sumAbs += Math.abs(slice[i].close - slice[i - 1].close);
  }
  return sumAbs > 0 ? Math.min(1, Math.max(0, netChange / sumAbs)) : 0;
}

function computeRealizedVolRatio(candles: Candle[], shortWin = 10, longWin = 50): number {
  if (candles.length < longWin + 2) return 1.0;
  const returns: number[] = [];
  for (let i = Math.max(1, candles.length - longWin); i < candles.length; i++) {
    const prev = candles[i - 1].close;
    const curr = candles[i].close;
    returns.push(prev > 0 ? Math.log(curr / prev) : 0);
  }
  const std = (arr: number[]) => {
    if (arr.length < 2) return 0;
    const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
    const v = arr.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / arr.length;
    return Math.sqrt(v);
  };
  const shortVol = std(returns.slice(-shortWin));
  const longVol = std(returns);
  return longVol > 1e-9 ? Math.min(5, Math.max(0.1, shortVol / longVol)) : 1.0;
}

function computeAtrPercentile(atrArr: number[], lookback = 100): number {
  const slice = atrArr.slice(-lookback).filter(x => Number.isFinite(x) && x > 0);
  if (slice.length < 2) return 50;
  const cur = slice[slice.length - 1];
  const below = slice.filter(v => v <= cur).length;
  return Number(((below / slice.length) * 100).toFixed(2));
}

/**
 * Computes an exact point-in-time, zero-lookahead feature vector from candles <= t.
 */
export function extractSetupFeatures(params: {
  symbol: string;
  timeframe: string;
  strategyId: StrategyId | string;
  candles: Candle[];
  signal: TradeSignal;
  orderFlow?: OrderFlowSnapshot | null;
  macroNews?: MacroNewsSnapshot | null;
  executed?: boolean;
  skipReason?: string | null;
}): SetupFeatureVector | null {
  const { symbol, timeframe, strategyId, candles, signal, orderFlow, macroNews } = params;
  if (!candles || candles.length < 20 || (signal.type !== 'BUY' && signal.type !== 'SELL')) {
    return null;
  }

  const last = candles[candles.length - 1];
  const ts = signal.timestamp || last.timestamp;
  const atrArr = TechnicalIndicators.getATR(candles, 14);
  const atr = Math.max(1e-8, atrArr[atrArr.length - 1] || last.close * 0.005);

  const vwapArr = TechnicalIndicators.getSessionVWAP(candles);
  const vwap = vwapArr[vwapArr.length - 1]?.vwap ?? last.close;
  const vp = TechnicalIndicators.getVolumeProfile(candles.slice(-80), 24, 0.7);
  const poc = vp?.poc ?? vwap;
  const vah = vp?.vah ?? last.high;
  const val = vp?.val ?? last.low;

  const fvgs = TechnicalIndicators.getFairValueGaps(candles, 20);
  const latestFvg = fvgs.length > 0 ? fvgs[fvgs.length - 1] : null;
  const fvgSizeAtr = latestFvg ? Math.abs(latestFvg.high - latestFvg.low) / atr : 0;

  const range = Math.max(1e-9, last.high - last.low);
  const sweepWick = signal.type === 'BUY'
    ? Math.min(last.open, last.close) - last.low
    : last.high - Math.max(last.open, last.close);
  const sweepWickRatio = Math.max(0, Math.min(1, sweepWick / range));
  const bodyDisplacementRatio = Math.abs(last.close - last.open) / atr;

  // Order flow features (live snapshot or causal candle delta proxy)
  const prevCandle = candles[candles.length - 2] || last;
  const candleDeltaSign = last.close >= last.open ? 1 : -1;
  const prevDeltaSign = prevCandle.close >= prevCandle.open ? 1 : -1;
  const cvdDeltaSlope = orderFlow
    ? Math.max(-5, Math.min(5, (orderFlow.cvdUsd || 0) / Math.max(1, orderFlow.buyVolumeUsd + orderFlow.sellVolumeUsd) * 5))
    : (candleDeltaSign * (last.volume / Math.max(1, prevCandle.volume)) - prevDeltaSign * 0.5);
  const imbalanceRatio = orderFlow
    ? orderFlow.bookImbalance
    : (last.close - last.open) / range;
  const absorptionFlag = sweepWickRatio >= 0.35 ? 1 : 0;
  const spreadBps = orderFlow?.spreadBps ?? 1.5;

  const atrPercentile100 = computeAtrPercentile(atrArr, 100);
  const realizedVolRatio = computeRealizedVolRatio(candles, 10, 50);
  const kaufmanEfficiencyRatio = computeKaufmanER(candles, 10);
  const session = detectMarketSession(symbol, ts);
  const sessionCode = encodeSessionFlag(session);

  let minutesToHighImpactNews = 1440;
  for (const h of macroNews?.headlines || []) {
    if (h.impactLevel === 'HIGH') {
      const diffMins = Math.abs(ts - h.publishedAt) / 60_000;
      if (diffMins < minutesToHighImpactNews) {
        minutesToHighImpactNews = Number(diffMins.toFixed(1));
      }
    }
  }

  const entryPrice = signal.price || last.close;
  const stopLoss = signal.stopLoss ?? (signal.type === 'BUY' ? entryPrice - atr * 1.5 : entryPrice + atr * 1.5);
  const takeProfit = signal.takeProfit ?? (signal.type === 'BUY' ? entryPrice + atr * 3.3 : entryPrice - atr * 3.3);

  return {
    id: `${symbol.replace(/[^A-Z0-9]/gi, '')}_${timeframe}_${ts}_${signal.type}`,
    timestamp: ts,
    symbol,
    timeframe,
    strategyId,
    side: signal.type,
    entryPrice,
    stopLoss,
    takeProfit,
    atr,
    executed: Boolean(params.executed),
    skipReason: params.skipReason ?? null,
    distToVwapAtr: Number(((last.close - vwap) / atr).toFixed(4)),
    distToPocAtr: Number(((last.close - poc) / atr).toFixed(4)),
    distToVahAtr: Number(((last.close - vah) / atr).toFixed(4)),
    distToValAtr: Number(((last.close - val) / atr).toFixed(4)),
    fvgSizeAtr: Number(fvgSizeAtr.toFixed(4)),
    sweepWickRatio: Number(sweepWickRatio.toFixed(4)),
    bodyDisplacementRatio: Number(bodyDisplacementRatio.toFixed(4)),
    cvdDeltaSlope: Number(cvdDeltaSlope.toFixed(4)),
    imbalanceRatio: Number(imbalanceRatio.toFixed(4)),
    absorptionFlag,
    spreadBps: Number(spreadBps.toFixed(2)),
    atrPercentile100,
    realizedVolRatio: Number(realizedVolRatio.toFixed(4)),
    kaufmanEfficiencyRatio: Number(kaufmanEfficiencyRatio.toFixed(4)),
    sessionCode,
    minutesToHighImpactNews
  };
}

/**
 * Persists point-in-time setup feature vectors to SQLite (data/setup_events.db via node:sqlite if available)
 * and JSONL (data/setup_events.jsonl) for offline Triple-Barrier training.
 */
export class SetupDatasetLogger {
  private jsonlPath: string;
  private dbPath: string;
  private db: any = null;

  constructor(dataDir = path.join(process.cwd(), 'data')) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.jsonlPath = path.join(dataDir, 'setup_events.jsonl');
    this.dbPath = path.join(dataDir, 'setup_events.db');
  }

  close(): void {
    if (this.db) {
      try {
        this.db.close();
      } catch {}
      this.db = null;
    }
  }

  private initSqlite(): void {
    try {
      // Built-in node:sqlite (Node >= 22.5)
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { DatabaseSync } = require('node:sqlite');
      this.db = new DatabaseSync(this.dbPath);
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS setup_events (
          id TEXT PRIMARY KEY,
          timestamp INTEGER,
          symbol TEXT,
          timeframe TEXT,
          strategyId TEXT,
          side TEXT,
          entryPrice REAL,
          stopLoss REAL,
          takeProfit REAL,
          atr REAL,
          executed INTEGER,
          skipReason TEXT,
          distToVwapAtr REAL,
          distToPocAtr REAL,
          distToVahAtr REAL,
          distToValAtr REAL,
          fvgSizeAtr REAL,
          sweepWickRatio REAL,
          bodyDisplacementRatio REAL,
          cvdDeltaSlope REAL,
          imbalanceRatio REAL,
          absorptionFlag INTEGER,
          spreadBps REAL,
          atrPercentile100 REAL,
          realizedVolRatio REAL,
          kaufmanEfficiencyRatio REAL,
          sessionCode INTEGER,
          minutesToHighImpactNews REAL
        )
      `);
    } catch {
      this.db = null;
    }
  }

  log(vec: SetupFeatureVector | null): void {
    if (!vec) return;
    try {
      fs.appendFileSync(this.jsonlPath, `${JSON.stringify(vec)}\n`, 'utf8');
    } catch {}

    if (!this.db) {
      this.initSqlite();
    }
    if (this.db) {
      try {
        const stmt = this.db.prepare(`
          INSERT OR REPLACE INTO setup_events (
            id, timestamp, symbol, timeframe, strategyId, side, entryPrice, stopLoss, takeProfit, atr,
            executed, skipReason, distToVwapAtr, distToPocAtr, distToVahAtr, distToValAtr, fvgSizeAtr,
            sweepWickRatio, bodyDisplacementRatio, cvdDeltaSlope, imbalanceRatio, absorptionFlag, spreadBps,
            atrPercentile100, realizedVolRatio, kaufmanEfficiencyRatio, sessionCode, minutesToHighImpactNews
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?
          )
        `);
        stmt.run(
          vec.id, vec.timestamp, vec.symbol, vec.timeframe, vec.strategyId, vec.side,
          vec.entryPrice, vec.stopLoss, vec.takeProfit, vec.atr,
          vec.executed ? 1 : 0, vec.skipReason,
          vec.distToVwapAtr, vec.distToPocAtr, vec.distToVahAtr, vec.distToValAtr, vec.fvgSizeAtr,
          vec.sweepWickRatio, vec.bodyDisplacementRatio, vec.cvdDeltaSlope, vec.imbalanceRatio,
          vec.absorptionFlag, vec.spreadBps, vec.atrPercentile100, vec.realizedVolRatio,
          vec.kaufmanEfficiencyRatio, vec.sessionCode, vec.minutesToHighImpactNews
        );
      } catch {} finally {
        this.close();
      }
    }
  }
}
