import { TechnicalIndicators } from '../indicators';
import { Candle, FvgZone } from '../types';
import { CouncilDecision } from '../agents/tradingCouncil';
import { OrderFlowSnapshot } from '../connectors/orderFlowConnector';
import {
  analyzeMarketStructure,
  detectCandlestickPattern,
  detectFairValueGaps,
  detectLiquiditySweeps,
  detectOrderBlocks,
  detectSupportResistance
} from './marketStructure';

export interface QuantRiskInput {
  emergencyShutdown: boolean;
  dailyLossLimitHit: boolean;
  killSwitchReason?: string | null;
  portfolioHeatPercent: number;
  dailyPnlPercent: number;
  consecutiveLosses: number;
}

export type QuantBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA';
export type QuantAgentDecision = 'BUY' | 'SELL' | 'WAIT' | 'VETO' | 'INSUFFICIENT_DATA';
export type FinalQuantDecision = 'STRONG BUY' | 'BUY' | 'WAIT' | 'SELL' | 'STRONG SELL';

export interface SpecializedAgentReport {
  id: string;
  name: string;
  role: string;
  state: string;
  bias: QuantBias;
  confidence: number | null;
  weight: number;
  decision: QuantAgentDecision;
  evidence: string[];
  conditions: string[];
  opportunities: string[];
  risks: string[];
  reason: string;
}

export interface QuantMarketEvent {
  id: string;
  timestamp: number;
  type:
    | 'LIQUIDITY_SWEEP'
    | 'BOS'
    | 'CHOCH'
    | 'FVG'
    | 'VWAP_CROSSOVER'
    | 'RSI_DIVERGENCE'
    | 'VOLUME_SPIKE'
    | 'VOLATILITY_EXPANSION'
    | 'ORDER_FLOW_IMBALANCE'
    | 'CVD_DIVERGENCE'
    | 'ABSORPTION_EVENT'
    | 'LIQUIDATION_CASCADE'
    | 'RISK_VETO';
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  title: string;
  explanation: string;
  impact: string;
}

export interface QuantIntelligencePayload {
  generatedAt: number;
  dataIntegrity: {
    classification: 'LIVE DATA' | 'HISTORICAL DATA' | 'UNAVAILABLE DATA';
    candleCount: number;
    lastBarTimestamp: number | null;
    ageMs: number | null;
    freshnessLabel: string;
    dataQualityScore: number;
  };
  signals: {
    momentum: {
      score: number;
      acceleration: number;
      divergence: 'BULLISH' | 'BEARISH' | 'NONE';
      trendStrength: number;
    };
    orderFlow: {
      buySellImbalancePct: number;
      cumulativeDelta: number;
      aggressiveFlow: 'BUYING' | 'SELLING' | 'BALANCED';
      pressureScore: number;
      volumeSpikeRatio: number;
      source?: string;
      flowBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
      flowConfidence?: number;
      bookImbalancePct?: number;
      depthSkew10bpPct?: number;
      spotCvdUsd?: number | null;
      perpCvdUsd?: number | null;
      cvdDivergence?: string;
      takerBuySellRatio?: number | null;
      fundingRatePct?: number | null;
      openInterestUsd?: number | null;
      whaleBuyCount?: number;
      whaleSellCount?: number;
      absorptionBias?: string;
      icebergBias?: string;
      microstructureSignal?: string;
      liveVenuesCount?: number;
      liqCascade?: boolean;
      pcrOi?: number | null;
      maxPainStrike?: number | null;
    };
    vwap: {
      currentVwap: number;
      deviationPct: number;
      upperBand: number;
      lowerBand: number;
      pricePosition: 'ABOVE' | 'BELOW' | 'AT_VWAP';
      event: 'RECLAIM' | 'REJECTION' | 'NEUTRAL';
    };
    volatility: {
      atr: number;
      atrPct: number;
      historicalVolPct: number;
      state: 'EXPANSION' | 'COMPRESSION' | 'NORMAL';
      regime: string;
    };
    rsi: {
      current: number;
      condition: 'OVERBOUGHT' | 'OVERSOLD' | 'NEUTRAL';
      divergence: 'BULLISH' | 'BEARISH' | 'NONE';
      momentumShift: 'BULLISH_SHIFT' | 'BEARISH_SHIFT' | 'NONE';
    };
    risk: {
      exposurePct: number;
      stopLossDistancePct: number;
      riskRewardRatio: number;
      suggestedSizePct: number;
      maxDrawdownPct: number;
      volAdjustedRiskScore: number;
    };
  };
  structure: {
    bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    event: string;
    lastSwingHigh: number | null;
    lastSwingLow: number | null;
    sellSideLiquidity: number;
    buySideLiquidity: number;
    bullishSweep: boolean;
    bearishSweep: boolean;
    supportLevels: number[];
    resistanceLevels: number[];
    unmitigatedFvgs: Array<{ type: 'BULLISH' | 'BEARISH'; top: number; bottom: number }>;
    swingSequence?: Array<'HH' | 'HL' | 'LH' | 'LL'>;
    candlestickPattern?: string;
    orderBlocks?: Array<{ type: 'BULLISH' | 'BEARISH'; low: number; high: number }>;
  };
  agents6: SpecializedAgentReport[];
  scoreSystem: {
    overallMarketConfidence: number;
    bullishProbability: number;
    bearishProbability: number;
    agentAgreementPct: number;
    marketVolatilityScore: number;
    riskScore: number;
    dataQualityScore: number;
    finalDecisionConfidence: number;
    finalDecision: FinalQuantDecision;
    executionPermission: 'GRANTED' | 'BLOCKED_VETO' | 'WAIT_CONFLUENCE' | 'INSUFFICIENT_DATA';
    vetoActive: boolean;
    vetoReasons: string[];
    conflictingSignals: string[];
    decisionDrivers: string[];
  };
  events: QuantMarketEvent[];
  narrative: {
    quick: string;
    detailed: string;
    expert: string;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round(v: number, digits = 2): number {
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
}

export function buildQuantIntelligence(params: {
  symbol: string;
  timeframe: string;
  candles: Candle[];
  council: CouncilDecision | null;
  riskSnapshot: QuantRiskInput;
  maxPortfolioHeatPct: number;
  maxDailyLossPct: number;
  kalmanZScore: number;
  kalmanFairPrice: number;
  maxDrawdownPct?: number;
  orderFlow?: OrderFlowSnapshot | null;
}): QuantIntelligencePayload {
  const {
    symbol,
    timeframe,
    candles,
    council,
    riskSnapshot,
    maxPortfolioHeatPct,
    maxDailyLossPct,
    kalmanZScore,
    kalmanFairPrice,
    maxDrawdownPct = 0,
    orderFlow = null
  } = params;

  const now = Date.now();
  const n = candles.length;
  const lastBar = n > 0 ? candles[n - 1] : null;
  const ageMs = lastBar ? Math.max(0, now - lastBar.timestamp) : null;

  let classification: 'LIVE DATA' | 'HISTORICAL DATA' | 'UNAVAILABLE DATA' = 'UNAVAILABLE DATA';
  let freshnessLabel = 'NO DATA';
  if (lastBar && ageMs !== null) {
    if (ageMs < 5 * 60 * 1000) {
      classification = 'LIVE DATA';
      freshnessLabel = ageMs < 60_000 ? `LIVE (${Math.round(ageMs / 1000)}s)` : `LIVE (${Math.round(ageMs / 60_000)}m)`;
    } else {
      classification = 'HISTORICAL DATA';
      freshnessLabel = `HISTORICAL (${Math.round(ageMs / 60_000)}m old)`;
    }
  }

  const dataQualityScore = n === 0 ? 0 : clamp(Math.round((Math.min(n, 120) / 120) * 70 + (classification === 'LIVE DATA' ? 30 : 10)), 0, 100);

  if (n < 30 || !lastBar) {
    const insuffAgent = (id: string, name: string, role: string, weight: number): SpecializedAgentReport => ({
      id,
      name,
      role,
      state: 'INSUFFICIENT DATA',
      bias: 'INSUFFICIENT_DATA',
      confidence: null,
      weight,
      decision: 'INSUFFICIENT_DATA',
      evidence: [`Only ${n} candles available (minimum 30 required)`],
      conditions: ['Awaiting market feed'],
      opportunities: [],
      risks: ['Cannot validate signal without closed candle history'],
      reason: 'INSUFFICIENT DATA'
    });

    return {
      generatedAt: now,
      dataIntegrity: {
        classification,
        candleCount: n,
        lastBarTimestamp: lastBar?.timestamp ?? null,
        ageMs,
        freshnessLabel,
        dataQualityScore
      },
      signals: {
        momentum: { score: 0, acceleration: 0, divergence: 'NONE', trendStrength: 0 },
        orderFlow: { buySellImbalancePct: 0, cumulativeDelta: 0, aggressiveFlow: 'BALANCED', pressureScore: 50, volumeSpikeRatio: 1 },
        vwap: { currentVwap: 0, deviationPct: 0, upperBand: 0, lowerBand: 0, pricePosition: 'AT_VWAP', event: 'NEUTRAL' },
        volatility: { atr: 0, atrPct: 0, historicalVolPct: 0, state: 'NORMAL', regime: 'INSUFFICIENT DATA' },
        rsi: { current: 50, condition: 'NEUTRAL', divergence: 'NONE', momentumShift: 'NONE' },
        risk: { exposurePct: riskSnapshot.portfolioHeatPercent, stopLossDistancePct: 0, riskRewardRatio: 0, suggestedSizePct: 0, maxDrawdownPct, volAdjustedRiskScore: 50 }
      },
      structure: {
        bias: 'NEUTRAL',
        event: 'NONE',
        lastSwingHigh: null,
        lastSwingLow: null,
        sellSideLiquidity: 0,
        buySideLiquidity: 0,
        bullishSweep: false,
        bearishSweep: false,
        supportLevels: [],
        resistanceLevels: [],
        unmitigatedFvgs: []
      },
      agents6: [
        insuffAgent('momentum', 'Momentum Agent', 'ROC / Acceleration / Divergence', 0.18),
        insuffAgent('liquidity', 'Liquidity Agent', 'Sweeps / FVG / S&R Pools', 0.20),
        insuffAgent('structure', 'Market Structure Agent', 'BOS / CHoCH / Pivots', 0.18),
        insuffAgent('vwap', 'VWAP Agent', 'Session VWAP & Bands', 0.16),
        insuffAgent('volatility', 'Volatility Agent', 'ATR / HV / Regime', 0.14),
        insuffAgent('risk', 'Risk Management Agent', 'Heat / Drawdown / R:R Gate', 0.14)
      ],
      scoreSystem: {
        overallMarketConfidence: 0,
        bullishProbability: 50,
        bearishProbability: 50,
        agentAgreementPct: 0,
        marketVolatilityScore: 0,
        riskScore: 50,
        dataQualityScore,
        finalDecisionConfidence: 0,
        finalDecision: 'WAIT',
        executionPermission: 'INSUFFICIENT_DATA',
        vetoActive: true,
        vetoReasons: ['INSUFFICIENT DATA: waiting for >= 30 candles'],
        conflictingSignals: [],
        decisionDrivers: ['Insufficient market history']
      },
      events: [],
      narrative: {
        quick: `${symbol} (${timeframe}) — INSUFFICIENT DATA (${n} bars). Waiting for live market candles.`,
        detailed: `${symbol} has only ${n} candles loaded. At least 30 closed bars are required before the 6-agent council can compute verified signals.`,
        expert: `DATA_QUALITY=${dataQualityScore}/100 · BARS=${n} · FEED=${freshnessLabel} · STATUS=INSUFFICIENT_DATA`
      }
    };
  }

  // --- Genuine Indicator & Structure Calculations ---
  const price = lastBar.close;
  const prevBar = candles[n - 2];
  const rsiSeries = TechnicalIndicators.getRSI(candles, 14);
  const currentRsi = rsiSeries.length > 0 ? rsiSeries[rsiSeries.length - 1] : 50;
  const prevRsi = rsiSeries.length > 3 ? rsiSeries[rsiSeries.length - 4] : currentRsi;

  const atrSeries = TechnicalIndicators.getATR(candles, 14);
  const currentAtr = atrSeries.length > 0 ? atrSeries[atrSeries.length - 1] : Math.max(price * 0.002, lastBar.high - lastBar.low);
  const avgAtr = atrSeries.length >= 20
    ? atrSeries.slice(-20).reduce((s, a) => s + a, 0) / 20
    : currentAtr;
  const atrPct = price > 0 ? (currentAtr / price) * 100 : 0;

  const adxSeries = TechnicalIndicators.getADX(candles, 14);
  const currentAdx = adxSeries.length > 0 ? adxSeries[adxSeries.length - 1].adx : 20;

  const vwapData = TechnicalIndicators.getSessionVWAP(candles);
  const lastVwapPt = vwapData.length > 0 ? vwapData[vwapData.length - 1] : null;
  const prevVwapPt = vwapData.length > 1 ? vwapData[vwapData.length - 2] : lastVwapPt;
  const currentVwap = lastVwapPt ? lastVwapPt.vwap : price;
  const prevVwap = prevVwapPt ? prevVwapPt.vwap : currentVwap;
  const upperBand = lastVwapPt ? lastVwapPt.upper : currentVwap + currentAtr;
  const lowerBand = lastVwapPt ? lastVwapPt.lower : currentVwap - currentAtr;
  const vwapDevPct = currentVwap > 0 ? ((price - currentVwap) / currentVwap) * 100 : 0;

  // Momentum: 10-bar ROC & acceleration
  const roc10 = n > 10 && candles[n - 11].close > 0 ? ((price - candles[n - 11].close) / candles[n - 11].close) * 100 : 0;
  const prevRoc10 = n > 14 && candles[n - 15].close > 0 ? ((candles[n - 5].close - candles[n - 15].close) / candles[n - 15].close) * 100 : roc10;
  const momAccel = roc10 - prevRoc10;
  const momScore = clamp(Math.round(roc10 * 18), -100, 100);

  // RSI divergence check over last 12 bars
  let rsiDiv: 'BULLISH' | 'BEARISH' | 'NONE' = 'NONE';
  if (n > 15 && rsiSeries.length > 12) {
    const p12 = candles[n - 12].close;
    const r12 = rsiSeries[rsiSeries.length - 12] ?? currentRsi;
    if (price < p12 && currentRsi > r12 + 3) rsiDiv = 'BULLISH';
    else if (price > p12 && currentRsi < r12 - 3) rsiDiv = 'BEARISH';
  }
  const rsiShift: 'BULLISH_SHIFT' | 'BEARISH_SHIFT' | 'NONE' =
    currentRsi > 52 && prevRsi <= 50 ? 'BULLISH_SHIFT' : currentRsi < 48 && prevRsi >= 50 ? 'BEARISH_SHIFT' : 'NONE';
  const rsiCond: 'OVERBOUGHT' | 'OVERSOLD' | 'NEUTRAL' =
    currentRsi >= 70 ? 'OVERBOUGHT' : currentRsi <= 30 ? 'OVERSOLD' : 'NEUTRAL';

  // Order Flow: fuse real-time L2/Tape/MCP/NSE-Options Order Flow when available, else OHLCV bar delta fallback
  const recent20 = candles.slice(-20);
  let buyVol = 0;
  let sellVol = 0;
  let cumDelta = 0;
  for (const c of recent20) {
    const rng = Math.max(1e-9, c.high - c.low);
    const buyFrac = clamp((c.close - c.low) / rng, 0.05, 0.95);
    const bV = c.volume * buyFrac;
    const sV = c.volume * (1 - buyFrac);
    buyVol += bV;
    sellVol += sV;
    cumDelta += bV - sV;
  }
  const totVol = Math.max(1e-9, buyVol + sellVol);
  const candleImbalancePct = ((buyVol - sellVol) / totVol) * 100;
  const avgVol20 = totVol / recent20.length;
  const candleVolSpikeRatio = avgVol20 > 0 ? lastBar.volume / avgVol20 : 1;

  const hasLiveFlow = Boolean(orderFlow && orderFlow.source !== 'OHLCV_SYNTHETIC');
  const liveBookPct = orderFlow ? orderFlow.bookImbalance * 100 : 0;
  const liveCompositePct = orderFlow ? (orderFlow.tradeDeltaPct * 0.6 + liveBookPct * 0.4) : candleImbalancePct;
  const imbalancePct = orderFlow
    ? (hasLiveFlow ? liveCompositePct : liveCompositePct * 0.7 + candleImbalancePct * 0.3)
    : candleImbalancePct;
  const effectiveCumDelta = orderFlow ? orderFlow.cvdUsd : cumDelta;
  const volSpikeRatio = orderFlow ? Math.max(candleVolSpikeRatio, orderFlow.volumeZScore || 0) : candleVolSpikeRatio;
  const aggressiveFlow: 'BUYING' | 'SELLING' | 'BALANCED' = orderFlow
    ? (orderFlow.flowBias === 'BULLISH' || imbalancePct > 12 ? 'BUYING' : orderFlow.flowBias === 'BEARISH' || imbalancePct < -12 ? 'SELLING' : 'BALANCED')
    : (imbalancePct > 12 ? 'BUYING' : imbalancePct < -12 ? 'SELLING' : 'BALANCED');
  const pressureScore = orderFlow
    ? clamp(Math.round(orderFlow.flowBias === 'NEUTRAL' ? 50 + imbalancePct * 0.6 : orderFlow.flowConfidence), 0, 100)
    : clamp(Math.round(50 + imbalancePct * 1.1), 0, 100);

  // Historical Volatility (log return std dev * sqrt(252))
  const rets: number[] = [];
  for (let i = Math.max(1, n - 30); i < n; i++) {
    if (candles[i - 1].close > 0 && candles[i].close > 0) {
      rets.push(Math.log(candles[i].close / candles[i - 1].close));
    }
  }
  const meanRet = rets.length > 0 ? rets.reduce((s, r) => s + r, 0) / rets.length : 0;
  const varRet = rets.length > 1 ? rets.reduce((s, r) => s + Math.pow(r - meanRet, 2), 0) / (rets.length - 1) : 0;
  const hvPct = Math.sqrt(varRet) * Math.sqrt(252) * 100;
  const atrRatio = avgAtr > 0 ? currentAtr / avgAtr : 1;
  const volState: 'EXPANSION' | 'COMPRESSION' | 'NORMAL' =
    atrRatio >= 1.25 ? 'EXPANSION' : atrRatio <= 0.78 ? 'COMPRESSION' : 'NORMAL';

  // VWAP Position & Event
  const vwapPos: 'ABOVE' | 'BELOW' | 'AT_VWAP' =
    vwapDevPct > 0.08 ? 'ABOVE' : vwapDevPct < -0.08 ? 'BELOW' : 'AT_VWAP';
  const vwapEvent: 'RECLAIM' | 'REJECTION' | 'NEUTRAL' =
    prevBar.close <= prevVwap && price > currentVwap
      ? 'RECLAIM'
      : prevBar.close >= prevVwap && price < currentVwap
        ? 'REJECTION'
        : 'NEUTRAL';

  // Market Structure, Liquidity Sweeps, FVG, S&R, Candlestick & Order Blocks
  const struct = analyzeMarketStructure(candles);
  const liq = detectLiquiditySweeps(candles, 20);
  const sr = detectSupportResistance(candles, currentAtr, 4);
  const fvgs: FvgZone[] = detectFairValueGaps(candles, 40).filter((f: FvgZone) => !f.mitigated).slice(-4);
  const candlePat = detectCandlestickPattern(candles);
  const orderBlocks = detectOrderBlocks(candles, 40);

  // Risk calculations
  const slDistPct = price > 0 ? (currentAtr * 1.5 / price) * 100 : 1.0;
  const rrRatio = 2.0;
  const suggestedSizePct = clamp(round(1.0 / Math.max(0.25, slDistPct), 2), 0.25, 2.0);
  const volAdjRiskScore = clamp(Math.round((riskSnapshot.portfolioHeatPercent / Math.max(0.5, maxPortfolioHeatPct)) * 60 + (atrRatio > 1.3 ? 30 : 10)), 0, 100);

  // --- 6 Specialized Agents ---
  const momBias: QuantBias = momScore > 12 ? 'BULLISH' : momScore < -12 ? 'BEARISH' : 'NEUTRAL';
  const momConf = clamp(Math.round(50 + Math.abs(momScore) * 0.42 + (momAccel * momScore > 0 ? 8 : -6)), 20, 95);
  const agentMomentum: SpecializedAgentReport = {
    id: 'momentum',
    name: 'Momentum Agent',
    role: 'ROC / Acceleration / Divergence',
    state: momAccel > 0 ? 'ACCELERATING' : momAccel < 0 ? 'DECELERATING' : 'STEADY',
    bias: momBias,
    confidence: momConf,
    weight: 0.18,
    decision: momBias === 'BULLISH' && momConf >= 60 ? 'BUY' : momBias === 'BEARISH' && momConf >= 60 ? 'SELL' : 'WAIT',
    evidence: [`10-bar ROC ${round(roc10, 2)}%`, `Accel ${round(momAccel, 2)}%`, `ADX ${round(currentAdx, 1)}`],
    conditions: [`Trend strength ${currentAdx >= 25 ? 'STRONG' : 'MODERATE'}`, `RSI ${round(currentRsi, 1)} (${rsiCond})`],
    opportunities: momBias !== 'NEUTRAL' ? [`${momBias} momentum continuation`] : [],
    risks: rsiDiv !== 'NONE' ? [`${rsiDiv} RSI divergence warns of exhaustion`] : [],
    reason: `${momBias} momentum (${momScore >= 0 ? '+' : ''}${momScore}) with ${momAccel >= 0 ? 'positive' : 'negative'} acceleration`
  };

  const liqBias: QuantBias = liq.bullishSweep || (fvgs.some(f => f.type === 'BULLISH') && imbalancePct > 5)
    ? 'BULLISH'
    : liq.bearishSweep || (fvgs.some(f => f.type === 'BEARISH') && imbalancePct < -5)
      ? 'BEARISH'
      : 'NEUTRAL';
  const liqConf = clamp(Math.round(52 + (liq.bullishSweep || liq.bearishSweep ? 24 : 0) + fvgs.length * 5 + Math.abs(imbalancePct) * 0.35), 25, 94);
  const agentLiquidity: SpecializedAgentReport = {
    id: 'liquidity',
    name: 'Liquidity Agent',
    role: 'Sweeps / Order Flow / FVG',
    state: liq.bullishSweep ? 'SSL SWEPT' : liq.bearishSweep ? 'BSL SWEPT' : `${fvgs.length} OPEN FVG`,
    bias: liqBias,
    confidence: liqConf,
    weight: 0.20,
    decision: liqBias === 'BULLISH' && liqConf >= 62 ? 'BUY' : liqBias === 'BEARISH' && liqConf >= 62 ? 'SELL' : 'WAIT',
    evidence: [
      `SSL ${round(liq.sellSideLiquidity, 2)} · BSL ${round(liq.buySideLiquidity, 2)}`,
      `Order Flow ${round(imbalancePct, 1)}% (${aggressiveFlow})`,
      `${fvgs.length} unmitigated FVG(s)`
    ],
    conditions: [liq.bullishSweep ? 'Sell-side liquidity sweep detected' : liq.bearishSweep ? 'Buy-side liquidity sweep detected' : 'No active sweep'],
    opportunities: fvgs.length > 0 ? [`${fvgs[0].type} FVG magnet zone`] : [],
    risks: volSpikeRatio > 2.2 ? ['High volume spike — watch for stop-hunt'] : [],
    reason: liq.bullishSweep
      ? 'Bullish SSL sweep + lower-wick rejection'
      : liq.bearishSweep
        ? 'Bearish BSL sweep + upper-wick rejection'
        : `Order-flow ${aggressiveFlow.toLowerCase()} (${round(imbalancePct, 1)}%)`
  };

  const structBias: QuantBias = struct.bias;
  const structConf = clamp(Math.round(50 + (struct.event !== 'NONE' ? 22 : 6) + (currentAdx >= 22 ? 10 : 0)), 25, 92);
  const agentStructure: SpecializedAgentReport = {
    id: 'structure',
    name: 'Market Structure Agent',
    role: 'BOS / CHoCH / S&R Levels',
    state: struct.event !== 'NONE' ? struct.event : struct.bias,
    bias: structBias,
    confidence: structConf,
    weight: 0.18,
    decision: structBias === 'BULLISH' && structConf >= 60 ? 'BUY' : structBias === 'BEARISH' && structConf >= 60 ? 'SELL' : 'WAIT',
    evidence: [
      `Structure bias: ${struct.bias}`,
      `Event: ${struct.event}`,
      `Support ${sr.supportLevels[0] ?? 'N/A'} · Resist ${sr.resistanceLevels[0] ?? 'N/A'}`
    ],
    conditions: [struct.event !== 'NONE' ? `Confirmed ${struct.event}` : 'Consolidating inside swing range'],
    opportunities: struct.event.includes('BULL') ? ['Bullish structural break'] : struct.event.includes('BEAR') ? ['Bearish structural break'] : [],
    risks: struct.event.startsWith('CHOCH') ? ['Trend reversal (CHoCH) in progress'] : [],
    reason: struct.event !== 'NONE' ? `${struct.event} confirmed on closed bar` : `${struct.bias} swing structure`
  };

  const vwapBias: QuantBias = vwapEvent === 'RECLAIM' || vwapDevPct > 0.15
    ? 'BULLISH'
    : vwapEvent === 'REJECTION' || vwapDevPct < -0.15
      ? 'BEARISH'
      : 'NEUTRAL';
  const vwapConf = clamp(Math.round(50 + (vwapEvent !== 'NEUTRAL' ? 22 : 0) + Math.min(20, Math.abs(vwapDevPct) * 18)), 25, 92);
  const agentVwap: SpecializedAgentReport = {
    id: 'vwap',
    name: 'VWAP Agent',
    role: 'Session VWAP & ±1σ Bands',
    state: vwapEvent !== 'NEUTRAL' ? `VWAP ${vwapEvent}` : vwapPos,
    bias: vwapBias,
    confidence: vwapConf,
    weight: 0.16,
    decision: vwapBias === 'BULLISH' && vwapConf >= 60 ? 'BUY' : vwapBias === 'BEARISH' && vwapConf >= 60 ? 'SELL' : 'WAIT',
    evidence: [
      `VWAP ${round(currentVwap, 2)} (dev ${vwapDevPct >= 0 ? '+' : ''}${round(vwapDevPct, 2)}%)`,
      `Bands [${round(lowerBand, 2)}, ${round(upperBand, 2)}]`,
      `Kalman Z ${round(kalmanZScore, 2)}`
    ],
    conditions: [`Price ${vwapPos} session VWAP`],
    opportunities: vwapEvent !== 'NEUTRAL' ? [`VWAP ${vwapEvent.toLowerCase()} setup`] : [],
    risks: Math.abs(vwapDevPct) > 1.5 ? ['Extended far from VWAP mean'] : [],
    reason: vwapEvent !== 'NEUTRAL' ? `Price triggered VWAP ${vwapEvent}` : `Trading ${vwapPos.toLowerCase()} VWAP (${round(vwapDevPct, 2)}%)`
  };

  const regimeLabel = council?.regime?.regime || (volState === 'EXPANSION' ? 'VOLATILITY_EXPANSION' : 'ADAPTIVE');
  const extremeVol = atrRatio > 1.85;
  const volBias: QuantBias = 'NEUTRAL';
  const volConf = clamp(Math.round(55 + (volState === 'NORMAL' ? 18 : volState === 'COMPRESSION' ? 10 : -10)), 25, 90);
  const agentVolatility: SpecializedAgentReport = {
    id: 'volatility',
    name: 'Volatility Agent',
    role: 'ATR / Historical Vol / Regime',
    state: volState,
    bias: volBias,
    confidence: volConf,
    weight: 0.14,
    decision: extremeVol ? 'WAIT' : 'WAIT',
    evidence: [`ATR ${round(currentAtr, 3)} (${round(atrPct, 2)}%)`, `HV ${round(hvPct, 1)}%`, `ATR ratio ${round(atrRatio, 2)}x`],
    conditions: [`Regime: ${regimeLabel}`, `Volatility state: ${volState}`],
    opportunities: volState === 'COMPRESSION' ? ['Volatility squeeze — breakout watch'] : [],
    risks: volState === 'EXPANSION' ? ['Elevated ATR expansion increases stop-out risk'] : [],
    reason: `${volState} (ATR ${round(atrRatio, 2)}x avg, HV ${round(hvPct, 1)}%)`
  };

  const heatRatio = maxPortfolioHeatPct > 0 ? riskSnapshot.portfolioHeatPercent / maxPortfolioHeatPct : 0;
  const riskVeto = riskSnapshot.emergencyShutdown || riskSnapshot.dailyLossLimitHit || heatRatio >= 1 || extremeVol;
  const riskReasons: string[] = [];
  if (riskSnapshot.emergencyShutdown) riskReasons.push(riskSnapshot.killSwitchReason || 'Emergency kill switch active');
  if (riskSnapshot.dailyLossLimitHit) riskReasons.push(`Daily loss limit (${maxDailyLossPct}%) reached`);
  if (heatRatio >= 1) riskReasons.push(`Portfolio heat ${round(riskSnapshot.portfolioHeatPercent, 2)}% >= ${maxPortfolioHeatPct}% cap`);
  if (extremeVol) riskReasons.push(`Extreme ATR expansion (${round(atrRatio, 2)}x) exceeds volatility gate`);

  const agentRisk: SpecializedAgentReport = {
    id: 'risk',
    name: 'Risk Management Agent',
    role: 'Heat / Drawdown / R:R Sentinel',
    state: riskVeto ? 'VETO ACTIVE' : heatRatio > 0.75 ? 'CAUTIOUS' : 'CLEAR',
    bias: 'NEUTRAL',
    confidence: riskVeto ? 95 : clamp(Math.round(88 - heatRatio * 35), 40, 95),
    weight: 0.14,
    decision: riskVeto ? 'VETO' : 'WAIT',
    evidence: [
      `Heat ${round(riskSnapshot.portfolioHeatPercent, 2)}% / ${maxPortfolioHeatPct}%`,
      `SL dist ~${round(slDistPct, 2)}% · R:R ${rrRatio}:1`,
      `Suggested size ${suggestedSizePct}%`
    ],
    conditions: [riskVeto ? 'Safety gate tripped' : 'Within risk limits'],
    opportunities: [],
    risks: riskReasons.length > 0 ? riskReasons : ['Standard market risk'],
    reason: riskVeto ? `VETO: ${riskReasons[0]}` : `Clear (${round(riskSnapshot.portfolioHeatPercent, 2)}% heat, ${rrRatio}:1 R:R)`
  };

  const ofBias: QuantBias = orderFlow
    ? (orderFlow.flowBias === 'BULLISH' ? 'BULLISH' : orderFlow.flowBias === 'BEARISH' ? 'BEARISH' : 'NEUTRAL')
    : (imbalancePct > 14 ? 'BULLISH' : imbalancePct < -14 ? 'BEARISH' : 'NEUTRAL');
  const ofConf = orderFlow
    ? orderFlow.flowConfidence
    : clamp(Math.round(50 + Math.abs(imbalancePct) * 0.9), 30, 85);
  const agentOrderFlow: SpecializedAgentReport = {
    id: 'orderflow',
    name: 'Order Flow Agent',
    role: 'L2 DOM · CVD · MCP · Absorption',
    state: orderFlow?.microstructureSignal || aggressiveFlow,
    bias: ofBias,
    confidence: ofConf,
    weight: hasLiveFlow ? 0.22 : 0.14,
    decision: ofBias === 'BULLISH' && ofConf >= 60 ? 'BUY' : ofBias === 'BEARISH' && ofConf >= 60 ? 'SELL' : 'WAIT',
    evidence: orderFlow
      ? [
          `Source: ${orderFlow.source}${orderFlow.liveVenuesCount ? ` (${orderFlow.liveVenuesCount}v)` : ''}`,
          `Book Imb ${round(orderFlow.bookImbalance * 100, 1)}% · Delta ${round(orderFlow.tradeDeltaPct, 1)}%`,
          `Whales ${orderFlow.whaleBuyCount}B/${orderFlow.whaleSellCount}S · ${orderFlow.cvdDivergence}`
        ]
      : [`OHLCV Flow Imbalance ${round(imbalancePct, 1)}%`, `RVOL ${round(volSpikeRatio, 2)}x`],
    conditions: orderFlow
      ? [orderFlow.microstructureSignal, ...(orderFlow.mcpSignals || []).slice(0, 2)]
      : ['Fallback OHLCV delta estimation'],
    opportunities: ofBias !== 'NEUTRAL' ? [`${ofBias} live order flow alignment`] : [],
    risks: orderFlow?.liqCascade ? ['Liquidation cascade active — heightened slippage risk'] : [],
    reason: orderFlow ? orderFlow.summary : `OHLCV delta ${round(imbalancePct, 1)}% (${aggressiveFlow})`
  };

  const fallbackAgents6 = [agentMomentum, agentLiquidity, agentStructure, agentVwap, agentOrderFlow, agentRisk];
  const agents6: SpecializedAgentReport[] = (council && council.votes && council.votes.length === 6)
    ? council.votes.map((v, idx) => ({
        id: ['structure', 'liquidity', 'technical', 'price_action', 'risk', 'director'][idx] || `agent_${idx + 1}`,
        name: v.agent,
        role: v.role,
        state: v.veto ? 'VETO ACTIVE' : v.vote === 'HOLD' ? 'WAIT' : v.vote,
        bias: v.vote === 'BUY' ? 'BULLISH' : v.vote === 'SELL' ? 'BEARISH' : 'NEUTRAL',
        confidence: v.confidence,
        weight: v.weight,
        decision: v.veto ? 'VETO' : v.vote === 'HOLD' ? 'WAIT' : v.vote,
        evidence: [v.reason],
        conditions: [`Regime: ${council.regime?.detailedRegime || regimeLabel}`, `Strategy: ${council.strategyProfile}`],
        opportunities: v.vote !== 'HOLD' ? [v.reason] : [],
        risks: v.veto ? [v.reason] : [],
        reason: v.reason
      }))
    : fallbackAgents6;

  // --- Council Aggregation & Probabilities (including Live Order Flow Agent) ---
  const directionalAgents = [agentMomentum, agentLiquidity, agentStructure, agentVwap, agentOrderFlow];
  let bullWeight = 0;
  let bearWeight = 0;
  let totalDirWeight = 0;
  const conflicts: string[] = [];

  for (const ag of directionalAgents) {
    const c = (ag.confidence ?? 50) / 100;
    totalDirWeight += ag.weight;
    if (ag.bias === 'BULLISH') bullWeight += ag.weight * c;
    else if (ag.bias === 'BEARISH') bearWeight += ag.weight * c;
  }
  if (bullWeight > 0.08 && bearWeight > 0.08) {
    conflicts.push(`Directional split: Bullish (${Math.round((bullWeight / totalDirWeight) * 100)}%) vs Bearish (${Math.round((bearWeight / totalDirWeight) * 100)}%)`);
  }

  const rawBull = totalDirWeight > 0 ? bullWeight / totalDirWeight : 0;
  const rawBear = totalDirWeight > 0 ? bearWeight / totalDirWeight : 0;
  const sumBB = rawBull + rawBear;
  const bullishProbability = sumBB > 0 ? clamp(Math.round((rawBull / (sumBB + 0.35)) * 100 + (rawBull > rawBear ? 12 : 0)), 5, 95) : 50;
  const bearishProbability = sumBB > 0 ? clamp(Math.round((rawBear / (sumBB + 0.35)) * 100 + (rawBear > rawBull ? 12 : 0)), 5, 95) : 50;

  const bullCount = directionalAgents.filter(a => a.bias === 'BULLISH').length;
  const bearCount = directionalAgents.filter(a => a.bias === 'BEARISH').length;
  const maxAligned = Math.max(bullCount, bearCount);
  const agentAgreementPct = Math.round((maxAligned / directionalAgents.length) * 100);

  const weightedScore = clamp(
    Math.round(50 + (rawBull - rawBear) * 48 + (council ? (council.consensusScore - 50) * 0.25 : 0)),
    0,
    100
  );

  let finalDecision: FinalQuantDecision = 'WAIT';
  if (!riskVeto) {
    if (bullishProbability >= 72 && maxAligned >= 3) finalDecision = 'STRONG BUY';
    else if (bullishProbability >= 58 && bullCount >= 2 && bullCount > bearCount) finalDecision = 'BUY';
    else if (bearishProbability >= 72 && maxAligned >= 3) finalDecision = 'STRONG SELL';
    else if (bearishProbability >= 58 && bearCount >= 2 && bearCount > bullCount) finalDecision = 'SELL';
  }

  const executionPermission: 'GRANTED' | 'BLOCKED_VETO' | 'WAIT_CONFLUENCE' | 'INSUFFICIENT_DATA' =
    riskVeto ? 'BLOCKED_VETO' : finalDecision === 'WAIT' ? 'WAIT_CONFLUENCE' : 'GRANTED';

  const decisionDrivers: string[] = [];
  if (riskVeto) decisionDrivers.push(`VETO: ${riskReasons[0]}`);
  else if (finalDecision !== 'WAIT') decisionDrivers.push(`${maxAligned}/${directionalAgents.length} directional agents aligned ${finalDecision}`);
  else decisionDrivers.push(`Waiting for >=2 aligned agents & >=58% probability (currently ${agentAgreementPct}% aligned)`);

  // --- Event-Driven Market Events ---
  const events: QuantMarketEvent[] = [];
  if (liq.bullishSweep || liq.bearishSweep) {
    events.push({
      id: `sweep-${lastBar.timestamp}`,
      timestamp: lastBar.timestamp,
      type: 'LIQUIDITY_SWEEP',
      severity: 'HIGH',
      bias: liq.bullishSweep ? 'BULLISH' : 'BEARISH',
      title: liq.bullishSweep ? 'Bullish Sell-Side Liquidity Sweep' : 'Bearish Buy-Side Liquidity Sweep',
      explanation: liq.bullishSweep ? `Wick swept SSL (${round(liq.sellSideLiquidity, 2)}) and reclaimed` : `Wick swept BSL (${round(liq.buySideLiquidity, 2)}) and rejected`,
      impact: 'High-probability reversal liquidity event'
    });
  }
  if (struct.event !== 'NONE') {
    const isCho = struct.event.startsWith('CHOCH');
    const isBull = struct.event.endsWith('BULL');
    events.push({
      id: `struct-${lastBar.timestamp}`,
      timestamp: lastBar.timestamp,
      type: isCho ? 'CHOCH' : 'BOS',
      severity: isCho ? 'HIGH' : 'MEDIUM',
      bias: isBull ? 'BULLISH' : 'BEARISH',
      title: `${struct.event.replace('_', ' ')} Confirmed`,
      explanation: `Closed bar broke ${isBull ? 'swing high' : 'swing low'} structure`,
      impact: isCho ? 'Potential trend character shift' : 'Trend continuation confirmed'
    });
  }
  if (fvgs.length > 0) {
    const latestFvg = fvgs[fvgs.length - 1];
    events.push({
      id: `fvg-${lastBar.timestamp}`,
      timestamp: lastBar.timestamp,
      type: 'FVG',
      severity: 'MEDIUM',
      bias: latestFvg.type,
      title: `${latestFvg.type} Fair Value Gap Active`,
      explanation: `Imbalance zone [${round(latestFvg.low, 2)} – ${round(latestFvg.high, 2)}]`,
      impact: 'Price magnet / institutional fill zone'
    });
  }
  if (vwapEvent !== 'NEUTRAL') {
    events.push({
      id: `vwap-${lastBar.timestamp}`,
      timestamp: lastBar.timestamp,
      type: 'VWAP_CROSSOVER',
      severity: 'MEDIUM',
      bias: vwapEvent === 'RECLAIM' ? 'BULLISH' : 'BEARISH',
      title: `Session VWAP ${vwapEvent}`,
      explanation: `Price crossed ${vwapEvent === 'RECLAIM' ? 'above' : 'below'} VWAP (${round(currentVwap, 2)})`,
      impact: vwapEvent === 'RECLAIM' ? 'Supports bullish intraday bias' : 'Supports bearish intraday bias'
    });
  }
  if (rsiDiv !== 'NONE') {
    events.push({
      id: `rsidiv-${lastBar.timestamp}`,
      timestamp: lastBar.timestamp,
      type: 'RSI_DIVERGENCE',
      severity: 'MEDIUM',
      bias: rsiDiv,
      title: `${rsiDiv} RSI Divergence`,
      explanation: `Price vs RSI(14) diverging (${round(currentRsi, 1)})`,
      impact: 'Momentum exhaustion warning'
    });
  }
  if (volSpikeRatio >= 1.8) {
    events.push({
      id: `vol-${lastBar.timestamp}`,
      timestamp: lastBar.timestamp,
      type: 'VOLUME_SPIKE',
      severity: volSpikeRatio >= 2.5 ? 'HIGH' : 'MEDIUM',
      bias: aggressiveFlow === 'BUYING' ? 'BULLISH' : aggressiveFlow === 'SELLING' ? 'BEARISH' : 'NEUTRAL',
      title: `Volume Spike (${round(volSpikeRatio, 2)}x Avg)`,
      explanation: `Aggressive ${aggressiveFlow.toLowerCase()} volume surge`,
      impact: 'Confirms institutional participation'
    });
  }
  if (volState === 'EXPANSION') {
    events.push({
      id: `atr-${lastBar.timestamp}`,
      timestamp: lastBar.timestamp,
      type: 'VOLATILITY_EXPANSION',
      severity: extremeVol ? 'HIGH' : 'MEDIUM',
      bias: 'NEUTRAL',
      title: `Volatility Expansion (ATR ${round(atrRatio, 2)}x)`,
      explanation: `ATR rose to ${round(atrPct, 2)}% of spot price`,
      impact: extremeVol ? 'Triggers Risk Sentinel WAIT gate' : 'Widen stop-loss distance'
    });
  }
  if (orderFlow && orderFlow.flowBias !== 'NEUTRAL' && orderFlow.flowConfidence >= 64) {
    events.push({
      id: `of-imb-${lastBar.timestamp}`,
      timestamp: orderFlow.timestamp || lastBar.timestamp,
      type: 'ORDER_FLOW_IMBALANCE',
      severity: orderFlow.flowConfidence >= 76 ? 'HIGH' : 'MEDIUM',
      bias: orderFlow.flowBias,
      title: `Live Order Flow ${orderFlow.flowBias} (${orderFlow.flowConfidence}%)`,
      explanation: orderFlow.summary,
      impact: `${orderFlow.microstructureSignal} (${orderFlow.source})`
    });
  }
  if (orderFlow && orderFlow.absorptionBias && orderFlow.absorptionBias !== 'NONE') {
    events.push({
      id: `of-abs-${lastBar.timestamp}`,
      timestamp: orderFlow.timestamp || lastBar.timestamp,
      type: 'ABSORPTION_EVENT',
      severity: 'HIGH',
      bias: orderFlow.absorptionBias,
      title: `${orderFlow.absorptionBias === 'BULLISH' ? 'Bid' : 'Ask'} Absorption Detected`,
      explanation: orderFlow.microstructureSignal,
      impact: 'Passive liquidity absorbing aggressive market orders'
    });
  }
  if (orderFlow && orderFlow.cvdDivergence !== 'ALIGNED') {
    events.push({
      id: `of-div-${lastBar.timestamp}`,
      timestamp: orderFlow.timestamp || lastBar.timestamp,
      type: 'CVD_DIVERGENCE',
      severity: 'MEDIUM',
      bias: orderFlow.cvdDivergence === 'BULLISH_DIVERGENCE' ? 'BULLISH' : 'BEARISH',
      title: `Spot vs Perp ${orderFlow.cvdDivergence.replace('_', ' ')}`,
      explanation: `Spot CVD ${orderFlow.spotCvdUsd ?? 0} vs Perp CVD ${orderFlow.perpCvdUsd ?? 0}`,
      impact: 'Spot leading or diverging from leveraged perp flow'
    });
  }
  if (orderFlow?.liqCascade) {
    events.push({
      id: `of-liq-${lastBar.timestamp}`,
      timestamp: orderFlow.timestamp || lastBar.timestamp,
      type: 'LIQUIDATION_CASCADE',
      severity: 'HIGH',
      bias: (orderFlow.longLiq5mUsd || 0) > (orderFlow.shortLiq5mUsd || 0) ? 'BEARISH' : 'BULLISH',
      title: '5m Liquidation Cascade Active',
      explanation: `Longs $${Math.round((orderFlow.longLiq5mUsd || 0) / 1000)}K · Shorts $${Math.round((orderFlow.shortLiq5mUsd || 0) / 1000)}K`,
      impact: 'Forced liquidations driving short-term volatility'
    });
  }
  if (riskVeto) {
    events.push({
      id: `veto-${lastBar.timestamp}`,
      timestamp: lastBar.timestamp,
      type: 'RISK_VETO',
      severity: 'HIGH',
      bias: 'NEUTRAL',
      title: 'Risk Sentinel Veto Active',
      explanation: riskReasons[0] || 'Safety threshold exceeded',
      impact: 'Execution blocked until risk normalizes'
    });
  }

  // --- 3-Level AI Narrative ---
  const consensusBias = bullishProbability > bearishProbability + 5 ? 'BULLISH' : bearishProbability > bullishProbability + 5 ? 'BEARISH' : 'NEUTRAL';
  const flowSummaryLine = orderFlow
    ? `Order Flow (${orderFlow.source}${orderFlow.liveVenuesCount ? ` · ${orderFlow.liveVenuesCount} venues` : ''}): ${orderFlow.summary} [${orderFlow.microstructureSignal}].`
    : `Order Flow (OHLCV): ${round(imbalancePct, 1)}% (${aggressiveFlow}).`;
  const quickNar = `${symbol} (${timeframe}) — ${finalDecision} · ${consensusBias} (${agentAgreementPct}% agreement) · Flow ${ofBias} (${round(imbalancePct, 1)}%) · ${vwapPos} VWAP.`;
  const detailedNar = [
    `${symbol} is in ${regimeLabel} (${volState} volatility, ATR ${round(atrPct, 2)}%).`,
    flowSummaryLine,
    `VWAP Agent: price trading ${vwapPos.toLowerCase()} session VWAP (${round(currentVwap, 2)}, ${vwapDevPct >= 0 ? '+' : ''}${round(vwapDevPct, 2)}%).`,
    `Liquidity Agent: ${agentLiquidity.reason}.`,
    `Momentum Agent: ${agentMomentum.reason}.`,
    `Council Consensus: ${consensusBias} (${bullishProbability}% bull / ${bearishProbability}% bear).`,
    `Risk Sentinel: ${executionPermission === 'GRANTED' ? `APPROVED (${finalDecision})` : `${finalDecision} — ${riskVeto ? riskReasons[0] : 'awaiting higher confluence'}`}.`
  ].join(' ');
  const expertNar = `SYMBOL=${symbol} TF=${timeframe} · FEED=${freshnessLabel} · SCORE=${weightedScore}/100 · P(BULL)=${bullishProbability}% P(BEAR)=${bearishProbability}% · AGREEMENT=${agentAgreementPct}% · ROC10=${round(roc10, 2)}% ACCEL=${round(momAccel, 2)}% · FLOW_SRC=${orderFlow?.source ?? 'OHLCV'} FLOW_IMBAL=${round(imbalancePct, 1)}% BOOK_IMB=${orderFlow ? round(orderFlow.bookImbalance * 100, 1) : 0}% CVD=${Math.round(effectiveCumDelta)} RVOL=${round(volSpikeRatio, 2)}x · VWAP=${round(currentVwap, 2)} (${round(vwapDevPct, 2)}%) · KALMAN_FAIR=${round(kalmanFairPrice, 2)} Z=${round(kalmanZScore, 2)} · ATR=${round(currentAtr, 3)} (${round(atrPct, 2)}%, ${round(atrRatio, 2)}x) HV=${round(hvPct, 1)}% · RSI14=${round(currentRsi, 1)} ADX14=${round(currentAdx, 1)} · STRUCT=${struct.bias}/${struct.event} · HEAT=${round(riskSnapshot.portfolioHeatPercent, 2)}%/${maxPortfolioHeatPct}% · PERMISSION=${executionPermission}`;

  return {
    generatedAt: now,
    dataIntegrity: {
      classification,
      candleCount: n,
      lastBarTimestamp: lastBar.timestamp,
      ageMs,
      freshnessLabel,
      dataQualityScore
    },
    signals: {
      momentum: {
        score: momScore,
        acceleration: round(momAccel, 3),
        divergence: rsiDiv,
        trendStrength: round(currentAdx, 1)
      },
      orderFlow: {
        buySellImbalancePct: round(imbalancePct, 1),
        cumulativeDelta: round(effectiveCumDelta, 2),
        aggressiveFlow,
        pressureScore,
        volumeSpikeRatio: round(volSpikeRatio, 2),
        source: orderFlow?.source ?? 'OHLCV_SYNTHETIC',
        flowBias: orderFlow?.flowBias ?? 'NEUTRAL',
        flowConfidence: orderFlow?.flowConfidence ?? pressureScore,
        bookImbalancePct: orderFlow ? round(orderFlow.bookImbalance * 100, 1) : 0,
        depthSkew10bpPct: orderFlow && typeof orderFlow.depthSkew10bp === 'number' ? round(orderFlow.depthSkew10bp * 100, 1) : 0,
        spotCvdUsd: orderFlow?.spotCvdUsd ?? null,
        perpCvdUsd: orderFlow?.perpCvdUsd ?? null,
        cvdDivergence: orderFlow?.cvdDivergence ?? 'ALIGNED',
        takerBuySellRatio: orderFlow?.takerBuySellRatio ?? null,
        fundingRatePct: orderFlow?.fundingRatePct ?? null,
        openInterestUsd: orderFlow?.openInterestUsd ?? null,
        whaleBuyCount: orderFlow?.whaleBuyCount ?? 0,
        whaleSellCount: orderFlow?.whaleSellCount ?? 0,
        absorptionBias: orderFlow?.absorptionBias ?? 'NONE',
        icebergBias: orderFlow?.icebergBias ?? 'NONE',
        microstructureSignal: orderFlow?.microstructureSignal ?? 'OHLCV Bar Delta',
        liveVenuesCount: orderFlow?.liveVenuesCount ?? 0,
        liqCascade: Boolean(orderFlow?.liqCascade),
        pcrOi: orderFlow?.pcrOi ?? null,
        maxPainStrike: orderFlow?.maxPainStrike ?? null
      },
      vwap: {
        currentVwap: round(currentVwap, 4),
        deviationPct: round(vwapDevPct, 3),
        upperBand: round(upperBand, 4),
        lowerBand: round(lowerBand, 4),
        pricePosition: vwapPos,
        event: vwapEvent
      },
      volatility: {
        atr: round(currentAtr, 4),
        atrPct: round(atrPct, 3),
        historicalVolPct: round(hvPct, 2),
        state: volState,
        regime: regimeLabel
      },
      rsi: {
        current: round(currentRsi, 1),
        condition: rsiCond,
        divergence: rsiDiv,
        momentumShift: rsiShift
      },
      risk: {
        exposurePct: round(riskSnapshot.portfolioHeatPercent, 2),
        stopLossDistancePct: round(slDistPct, 2),
        riskRewardRatio: rrRatio,
        suggestedSizePct,
        maxDrawdownPct: round(maxDrawdownPct, 2),
        volAdjustedRiskScore: volAdjRiskScore
      }
    },
    structure: {
      bias: struct.bias,
      event: struct.event,
      lastSwingHigh: struct.lastSwingHigh,
      lastSwingLow: struct.lastSwingLow,
      sellSideLiquidity: round(liq.sellSideLiquidity, 4),
      buySideLiquidity: round(liq.buySideLiquidity, 4),
      bullishSweep: liq.bullishSweep,
      bearishSweep: liq.bearishSweep,
      supportLevels: sr.supportLevels,
      resistanceLevels: sr.resistanceLevels,
      unmitigatedFvgs: fvgs.map((f: FvgZone) => ({ type: f.type, top: round(f.high, 4), bottom: round(f.low, 4) })),
      swingSequence: struct.swingSequence,
      candlestickPattern: candlePat.pattern,
      orderBlocks: orderBlocks.map(ob => ({ type: ob.type, low: round(ob.low, 4), high: round(ob.high, 4) }))
    },
    agents6,
    scoreSystem: {
      overallMarketConfidence: weightedScore,
      bullishProbability,
      bearishProbability,
      agentAgreementPct,
      marketVolatilityScore: clamp(Math.round(atrRatio * 50), 0, 100),
      riskScore: volAdjRiskScore,
      dataQualityScore,
      finalDecisionConfidence: riskVeto ? 0 : Math.max(bullishProbability, bearishProbability),
      finalDecision,
      executionPermission,
      vetoActive: riskVeto,
      vetoReasons: riskReasons,
      conflictingSignals: conflicts,
      decisionDrivers
    },
    events,
    narrative: {
      quick: quickNar,
      detailed: detailedNar,
      expert: expertNar
    }
  };
}
