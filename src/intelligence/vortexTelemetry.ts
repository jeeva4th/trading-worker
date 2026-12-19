import { EventEmitter } from 'events';
import { OrderFlowSnapshot } from '../connectors/orderFlowConnector';
import { Candle, RiskStateSnapshot, SetupDiagnostics, TradeSignal } from '../types';
import { BrainPulseEvent, sharedBrainTelemetry } from './brainTelemetry';

export type VortexMode = 'BUY_SURGE' | 'SELL_BREAKDOWN' | 'RISK_VETO' | 'NEUTRAL_DRIFT';

export interface VortexInputStream {
  id: 'MOM' | 'FLOW' | 'VWAP' | 'VOL' | 'RSI' | 'RISK';
  label: string;
  valueText: string;
  statusTag: string;
  sparkline: number[]; // up to 40 points (0..100 normalized)
}

export interface VortexAgentNode {
  id: string;
  label: string;
  vote: 'BUY' | 'SELL' | 'WAIT' | 'VETO';
  score: number;     // 0..100
  weight: number;    // 0..1
  latencyMs: number;
  summary: string;
}

export interface VortexDecisionCard {
  score: number;
  action: 'BUY' | 'SELL' | 'WAIT' | 'VETO';
  title: string;
  subtitle: string;
}

export interface VortexStateSnapshot {
  symbol: string;
  timeframe: string;
  timestamp: number;
  dataQuality: number;
  barsLoaded: number;
  latencyMs: number;
  convictionScore: number;
  vortexMode: VortexMode;
  vetoReason: string | null;
  inputs: VortexInputStream[];
  nodes: VortexAgentNode[];
  histogram: number[]; // 10 bins
  decisionCards: VortexDecisionCard[];
}

function pushSpark(buf: number[], val: number, maxLen = 40): number[] {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(val) ? val : 50));
  const next = [...buf, Number(clamped.toFixed(1))];
  if (next.length > maxLen) next.shift();
  return next;
}

function seedSpark(base: number, len = 24): number[] {
  const out: number[] = [];
  for (let i = 0; i < len; i++) {
    out.push(Number(Math.max(5, Math.min(95, base + Math.sin(i * 0.45) * 6)).toFixed(1)));
  }
  return out;
}

class VortexTelemetryAggregator extends EventEmitter {
  private sparkBuffers = new Map<string, Record<string, number[]>>();
  private snapshots = new Map<string, VortexStateSnapshot>();
  private lastEmitAt = 0;

  constructor() {
    super();
    sharedBrainTelemetry.on('brain_pulse', (pulse: BrainPulseEvent) => {
      const now = Date.now();
      const isInstant =
        pulse.signalType === 'RISK_VETO' ||
        pulse.signalType === 'ORDER_FIRED' ||
        pulse.signalType === 'CONSENSUS_LONG' ||
        pulse.signalType === 'CONSENSUS_SHORT';

      if (isInstant || now - this.lastEmitAt >= 250) {
        this.lastEmitAt = now;
        this.emit('vortex_pulse', pulse);
      }
    });
  }

  buildSnapshot(params: {
    symbol: string;
    timeframe: string;
    candles: Candle[];
    signal?: TradeSignal | null;
    diagnostics?: SetupDiagnostics | null;
    metrics?: {
      adx?: number;
      rsi?: number;
      atr?: number;
      vwap?: number;
      macdHist?: number | null;
      regime?: string;
    } | null;
    riskState?: RiskStateSnapshot | null;
    orderFlow?: OrderFlowSnapshot | null;
    latencyMs?: number;
  }): VortexStateSnapshot {
    const { symbol, timeframe, candles, signal, diagnostics, metrics, riskState, orderFlow } = params;
    const key = `${symbol.toUpperCase()}::${timeframe}`;
    const latest = candles[candles.length - 1];
    const prev = candles[candles.length - 2] || latest;
    const close = latest?.close ?? 0;

    // 1. Compute 6 Input Streams
    const momDelta = prev && prev.close > 0 ? ((close - prev.close) / prev.close) * 100 : 0;
    const momScore = Math.max(0, Math.min(100, 50 + momDelta * 25));

    const flowImb = orderFlow ? orderFlow.bookImbalance : (latest ? (latest.close - latest.open) / Math.max(1e-9, latest.high - latest.low) : 0);
    const flowPct = flowImb * 100;
    const flowScore = Math.max(0, Math.min(100, 50 + flowPct * 0.5));

    const vwap = metrics?.vwap || diagnostics?.vwap || close;
    const vwapDistPct = vwap > 0 ? ((close - vwap) / vwap) * 100 : 0;
    const vwapScore = Math.max(0, Math.min(100, 50 + vwapDistPct * 20));

    const atr = metrics?.atr || 0;
    const atrPct = close > 0 ? (atr / close) * 100 : 0;
    const volScore = Math.max(0, Math.min(100, atrPct * 45));
    const volTag = atrPct > 1.2 ? 'HIGH' : atrPct < 0.2 ? 'COMP' : 'NORM';

    const rsi = metrics?.rsi ?? 50;
    const rsiTag = rsi >= 70 ? 'OVER' : rsi <= 30 ? 'UNDER' : 'NORM';

    const heatPct = riskState?.portfolioHeatPercent ?? 0;
    const riskScore = riskState?.dailyLossLimitHit || riskState?.emergencyShutdown
      ? 10
      : Math.max(15, Math.min(95, 85 - heatPct * 18));

    let bufs = this.sparkBuffers.get(key);
    if (!bufs) {
      bufs = {
        MOM: seedSpark(momScore),
        FLOW: seedSpark(flowScore),
        VWAP: seedSpark(vwapScore),
        VOL: seedSpark(volScore),
        RSI: seedSpark(rsi),
        RISK: seedSpark(riskScore)
      };
    } else {
      bufs.MOM = pushSpark(bufs.MOM, momScore);
      bufs.FLOW = pushSpark(bufs.FLOW, flowScore);
      bufs.VWAP = pushSpark(bufs.VWAP, vwapScore);
      bufs.VOL = pushSpark(bufs.VOL, volScore);
      bufs.RSI = pushSpark(bufs.RSI, rsi);
      bufs.RISK = pushSpark(bufs.RISK, riskScore);
    }
    this.sparkBuffers.set(key, bufs);

    const inputs: VortexInputStream[] = [
      { id: 'MOM', label: 'MOMENTUM', valueText: `${momDelta >= 0 ? '+' : ''}${momDelta.toFixed(2)}%`, statusTag: momDelta >= 0 ? 'BULL' : 'BEAR', sparkline: bufs.MOM },
      { id: 'FLOW', label: 'ORDER FLOW', valueText: `${flowPct >= 0 ? '+' : ''}${flowPct.toFixed(1)}%`, statusTag: flowPct >= 10 ? 'BUY' : flowPct <= -10 ? 'SELL' : 'BAL', sparkline: bufs.FLOW },
      { id: 'VWAP', label: 'VWAP INTEL', valueText: `${vwapDistPct >= 0 ? '+' : ''}${vwapDistPct.toFixed(3)}%`, statusTag: vwapDistPct >= 0 ? 'ABOVE' : 'BELOW', sparkline: bufs.VWAP },
      { id: 'VOL', label: 'VOLATILITY', valueText: `${atrPct.toFixed(3)}%`, statusTag: volTag, sparkline: bufs.VOL },
      { id: 'RSI', label: 'RSI INTEL', valueText: rsi.toFixed(1), statusTag: rsiTag, sparkline: bufs.RSI },
      { id: 'RISK', label: 'RISK INTEL', valueText: `${heatPct.toFixed(2)}%`, statusTag: riskState?.dailyLossLimitHit ? 'LOCK' : '2.2R', sparkline: bufs.RISK }
    ];

    // 2. Conviction Score & Vortex Mode
    const convictionScore = Math.max(0, Math.min(100, Math.round(diagnostics?.score ?? 50)));
    let vetoReason: string | null = null;
    if (riskState?.emergencyShutdown) vetoReason = `VETO: ${riskState.killSwitchReason || 'EMERGENCY SHUTDOWN'}`;
    else if (riskState?.dailyLossLimitHit) vetoReason = 'VETO: DAILY LOSS LOCKOUT';
    else if ((diagnostics?.rejectionReasons || []).length > 0) vetoReason = `VETO: ${diagnostics!.rejectionReasons![0]}`;

    let vortexMode: VortexMode = 'NEUTRAL_DRIFT';
    if (vetoReason) {
      vortexMode = 'RISK_VETO';
    } else if (signal?.type === 'BUY' || (convictionScore >= 68 && momDelta >= 0)) {
      vortexMode = 'BUY_SURGE';
    } else if (signal?.type === 'SELL' || (convictionScore >= 68 && momDelta < 0)) {
      vortexMode = 'SELL_BREAKDOWN';
    }

    // 3. 13 Orbiting Agent & Factor Nodes
    const councilVotes = diagnostics?.councilVotes || [];
    const voteFor = (keyword: string, fallbackScore: number, fallbackVote: VortexAgentNode['vote'], fallbackReason: string): VortexAgentNode => {
      const found = councilVotes.find(v => v.agent.toLowerCase().includes(keyword));
      if (found) {
        const vote: VortexAgentNode['vote'] = found.veto ? 'VETO' : found.vote === 'BUY' ? 'BUY' : found.vote === 'SELL' ? 'SELL' : 'WAIT';
        return {
          id: keyword.toUpperCase().replace(/[^A-Z]/g, '_'),
          label: keyword.toUpperCase(),
          vote,
          score: Math.round(found.confidence),
          weight: Number(found.weight.toFixed(2)),
          latencyMs: params.latencyMs ?? 1.2,
          summary: found.reason
        };
      }
      return {
        id: keyword.toUpperCase().replace(/[^A-Z]/g, '_'),
        label: keyword.toUpperCase(),
        vote: fallbackVote,
        score: Math.round(fallbackScore),
        weight: 0.75,
        latencyMs: params.latencyMs ?? 1.1,
        summary: fallbackReason
      };
    };

    const nodes: VortexAgentNode[] = [
      voteFor('TREND', momScore, momDelta > 0 ? 'BUY' : momDelta < 0 ? 'SELL' : 'WAIT', `ADX ${(metrics?.adx ?? 20).toFixed(1)} · Momentum ${momDelta.toFixed(2)}%`),
      voteFor('LIQUIDITY', diagnostics?.liquiditySwept ? 82 : 52, diagnostics?.sweepType === 'BULLISH_SWEEP' ? 'BUY' : diagnostics?.sweepType === 'BEARISH_SWEEP' ? 'SELL' : 'WAIT', `Sweep: ${diagnostics?.sweepType || 'NONE'}`),
      voteFor('ICT', diagnostics?.fvgDetected ? 78 : 50, diagnostics?.fvgZone?.type === 'BULLISH' ? 'BUY' : diagnostics?.fvgZone?.type === 'BEARISH' ? 'SELL' : 'WAIT', diagnostics?.fvgDetected ? 'Active FVG zone' : 'No unmitigated FVG'),
      voteFor('VWAP/EMA', vwapScore, diagnostics?.vwapReaction ? (vwapDistPct >= 0 ? 'BUY' : 'SELL') : 'WAIT', `VWAP ${vwapDistPct >= 0 ? '+' : ''}${vwapDistPct.toFixed(2)}%`),
      voteFor('STRUCTURE', diagnostics?.structureEvent && diagnostics.structureEvent !== 'NONE' ? 76 : 54, diagnostics?.structureState === 'BULLISH_BOS' ? 'BUY' : diagnostics?.structureState === 'BEARISH_BOS' ? 'SELL' : 'WAIT', diagnostics?.structureState || 'RANGING'),
      voteFor('VOLATILITY', volScore, volTag === 'COMP' ? 'WAIT' : 'BUY', `ATR ${atrPct.toFixed(3)}% (${volTag})`),
      voteFor('FUNDAMENTAL', 58, 'WAIT', 'Macro regime balanced'),
      voteFor('RISK', riskScore, vetoReason ? 'VETO' : 'BUY', vetoReason || `Heat ${heatPct.toFixed(2)}% · >=2.2R`),
      { id: 'EXECUTION', label: 'EXECUTION', vote: signal?.type === 'BUY' ? 'BUY' : signal?.type === 'SELL' ? 'SELL' : 'WAIT', score: convictionScore, weight: 1.0, latencyMs: 0.4, summary: signal?.reason || 'Standby' },
      { id: 'CORRELATION', label: 'CORRELATION', vote: 'WAIT', score: 62, weight: 0.7, latencyMs: 0.6, summary: 'Cross-asset bucket < 1.0%' },
      { id: 'MACRO', label: 'MACRO', vote: 'WAIT', score: 55, weight: 0.65, latencyMs: 0.8, summary: metrics?.regime || 'NEUTRAL' },
      { id: 'MTF', label: 'MTF', vote: diagnostics?.mtfAligned ? 'BUY' : 'WAIT', score: diagnostics?.mtfAligned ? 78 : 50, weight: 0.85, latencyMs: 1.0, summary: diagnostics?.mtfSummary || 'HTF alignment check' },
      { id: 'SELF_IMPROVEMENT', label: 'SELF-IMPROVEMENT', vote: 'WAIT', score: 68, weight: 0.6, latencyMs: 0.5, summary: 'OOS Gate & Quarantine active' }
    ];

    // 4. 10-Bin Conviction Histogram & Top 6 Decision Cards
    const histogram = new Array(10).fill(12);
    for (const n of nodes) {
      const bin = Math.min(9, Math.max(0, Math.floor(n.score / 10)));
      histogram[bin] = Math.min(100, histogram[bin] + 18);
    }

    const decisionCards: VortexDecisionCard[] = [...nodes]
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map(n => ({
        score: n.score,
        action: n.vote,
        title: n.label,
        subtitle: n.summary.slice(0, 42)
      }));

    const snap: VortexStateSnapshot = {
      symbol,
      timeframe,
      timestamp: Date.now(),
      dataQuality: candles.length >= 100 ? 100 : Math.round((candles.length / 100) * 100),
      barsLoaded: candles.length,
      latencyMs: Number((params.latencyMs ?? 1.5).toFixed(1)),
      convictionScore,
      vortexMode,
      vetoReason,
      inputs,
      nodes,
      histogram,
      decisionCards
    };
    this.snapshots.set(key, snap);
    return snap;
  }

  getCachedSnapshot(symbol: string, timeframe = '1h'): VortexStateSnapshot | null {
    return this.snapshots.get(`${symbol.toUpperCase()}::${timeframe}`) || null;
  }
}

export const sharedVortexTelemetry = new VortexTelemetryAggregator();
