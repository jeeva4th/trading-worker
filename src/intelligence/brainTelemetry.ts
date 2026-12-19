import { EventEmitter } from 'events';

export type BrainNodeId =
  | 'FEED_EXCHANGE'
  | 'FEED_ORDERFLOW'
  | 'FEED_MACRO'
  | 'FEED_INDIA'
  | 'AGENT_TREND'
  | 'AGENT_LIQUIDITY'
  | 'AGENT_ICT'
  | 'AGENT_VWAP_EMA'
  | 'AGENT_STRUCTURE'
  | 'AGENT_VOLATILITY'
  | 'AGENT_FUNDAMENTAL'
  | 'AGENT_MTF'
  | 'SUPERBRAIN'
  | 'ML_GATE'
  | 'COUNCIL_DEBATE'
  | 'RISK_SHIELD'
  | 'EXECUTION_CORE';

export type BrainSignalType =
  | 'DATA_INGEST'
  | 'AGENT_VOTE'
  | 'DEBATE_CLASH'
  | 'CONSENSUS_LONG'
  | 'CONSENSUS_SHORT'
  | 'RISK_VETO'
  | 'ORDER_FIRED';

export interface BrainPulseEvent {
  id: string;
  timestamp: number;
  cycleId: string;
  sourceNode: BrainNodeId;
  targetNode: BrainNodeId;
  signalType: BrainSignalType;
  weight: number;     // 0..1
  confidence: number; // 0..100
  latencyMs: number;
  symbol: string;
  reason: string;     // max 120 chars
}

export interface BrainDecisionCycle {
  cycleId: string;
  symbol: string;
  timestamp: number;
  regime: string;
  outcome: 'APPROVED' | 'VETOED' | 'HOLD';
  bullForce: number; // 0..100
  bearForce: number; // 0..100
  totalLatencyMs: number;
  vetoReason: string | null;
  pulses: BrainPulseEvent[];
}

class BrainTelemetryBus extends EventEmitter {
  private history: BrainDecisionCycle[] = [];
  private activeCycles = new Map<string, BrainPulseEvent[]>();
  private seq = 0;
  private maxHistory = 50;

  nextCycleId(symbol: string): string {
    this.seq = (this.seq + 1) % 100_000;
    return `cyc_${Date.now()}_${this.seq}_${symbol.replace(/[^A-Z0-9]/gi, '')}`;
  }

  emitPulse(input: Omit<BrainPulseEvent, 'id' | 'timestamp'> & { timestamp?: number }): BrainPulseEvent {
    this.seq = (this.seq + 1) % 1_000_000;
    const pulse: BrainPulseEvent = {
      id: `bp_${Date.now()}_${this.seq}`,
      timestamp: input.timestamp ?? Date.now(),
      cycleId: input.cycleId,
      sourceNode: input.sourceNode,
      targetNode: input.targetNode,
      signalType: input.signalType,
      weight: Math.max(0, Math.min(1, Number(input.weight) || 0)),
      confidence: Math.max(0, Math.min(100, Number(input.confidence) || 0)),
      latencyMs: Math.max(0, Number(input.latencyMs) || 0),
      symbol: input.symbol || 'MARKET',
      reason: String(input.reason || '').slice(0, 120)
    };

    if (pulse.cycleId) {
      const list = this.activeCycles.get(pulse.cycleId) || [];
      list.push(pulse);
      if (list.length > 40) list.shift();
      this.activeCycles.set(pulse.cycleId, list);
      if (this.activeCycles.size > 80) {
        const firstKey = this.activeCycles.keys().next().value;
        if (firstKey) this.activeCycles.delete(firstKey);
      }
    }

    this.emit('brain_pulse', pulse);
    return pulse;
  }

  completeCycle(params: {
    cycleId: string;
    symbol: string;
    regime: string;
    outcome: 'APPROVED' | 'VETOED' | 'HOLD';
    bullForce: number;
    bearForce: number;
    totalLatencyMs: number;
    vetoReason?: string | null;
  }): BrainDecisionCycle {
    const pulses = this.activeCycles.get(params.cycleId) || [];
    this.activeCycles.delete(params.cycleId);
    const cycle: BrainDecisionCycle = {
      cycleId: params.cycleId,
      symbol: params.symbol,
      timestamp: Date.now(),
      regime: params.regime || 'UNKNOWN',
      outcome: params.outcome,
      bullForce: Math.round(params.bullForce),
      bearForce: Math.round(params.bearForce),
      totalLatencyMs: Number(params.totalLatencyMs.toFixed(2)),
      vetoReason: params.vetoReason ?? null,
      pulses
    };
    this.history.push(cycle);
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }
    return cycle;
  }

  getHistory(limit = 50): BrainDecisionCycle[] {
    return this.history.slice(-Math.min(this.maxHistory, Math.max(1, limit))).reverse();
  }
}

export const sharedBrainTelemetry = new BrainTelemetryBus();

export function mapAgentNameToNodeId(agentName: string): BrainNodeId {
  const n = (agentName || '').toLowerCase();
  if (n.includes('trend') || n.includes('momentum')) return 'AGENT_TREND';
  if (n.includes('liquid')) return 'AGENT_LIQUIDITY';
  if (n.includes('ict') || n.includes('fvg') || n.includes('order block')) return 'AGENT_ICT';
  if (n.includes('vwap') || n.includes('ema') || n.includes('technical')) return 'AGENT_VWAP_EMA';
  if (n.includes('structure') || n.includes('price action')) return 'AGENT_STRUCTURE';
  if (n.includes('volat') || n.includes('kalman')) return 'AGENT_VOLATILITY';
  if (n.includes('fund') || n.includes('macro') || n.includes('news')) return 'AGENT_FUNDAMENTAL';
  if (n.includes('mtf')) return 'AGENT_MTF';
  if (n.includes('super')) return 'SUPERBRAIN';
  if (n.includes('ml')) return 'ML_GATE';
  if (n.includes('risk')) return 'RISK_SHIELD';
  return 'COUNCIL_DEBATE';
}
