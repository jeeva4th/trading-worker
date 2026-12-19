import { OrderFlowSnapshot } from '../connectors/orderFlowConnector';
import { TechnicalIndicators } from '../indicators';
import { MarketIntelligenceEngine, MarketRegimeReport } from '../intelligence/marketRegime';
import { MacroNewsSnapshot } from '../news';
import { Candle, SetupDiagnostics, SignalType, StrategySettings, TradeSignal } from '../types';
import { computeRoundTripCostFrac, ExecutionCostModel, resolveSymbolCostRates } from './costModel';

export type SniperState =
  | 'IDLE'
  | 'LIQUIDITY_SWEEP'
  | 'ORDERFLOW_CONFIRMED'
  | 'MSS_DISPLACEMENT'
  | 'LIMIT_RETEST_ARMED'
  | 'EXECUTED'
  | 'EXPIRED';

export interface OrderFlowConfirmationInput {
  cvdDivergence?: 'BULLISH' | 'BEARISH' | 'NONE';
  absorptionSide?: 'BUY' | 'SELL' | 'NONE';
  footprintImbalance?: 'BUY' | 'SELL' | 'NONE';
  imbalanceRatio?: number;
  delta?: number;
}

export interface SniperArmedSetup {
  direction: 'LONG' | 'SHORT';
  sweepLevel: number;
  sweepExtremePrice: number;
  orderFlowSource: 'LIVE_ORDERFLOW' | 'CANDLE_PROXY';
  orderFlowReason: string;
  displacementCandleTs: number;
  limitEntryPrice: number;
  entryZoneLabel: string;
  stopLoss: number;
  takeProfit: number;
  netRiskReward: number;
  grossRiskReward: number;
  roundTripCostPerUnit: number;
  armedAtCandleIdx: number;
  armedAtTs: number;
  candlesWaited: number;
  maxWaitCandles: number;
}

export interface SniperMachineSnapshot {
  symbol: string;
  timeframe: string;
  state: SniperState;
  armed: SniperArmedSetup | null;
  lastTransitionReason: string;
  vetoReason: string | null;
  regimeReport: MarketRegimeReport | null;
  updatedAt: number;
}

export interface SniperEvalParams {
  symbol: string;
  timeframe?: string;
  candles: Candle[];
  macroNews?: MacroNewsSnapshot | null;
  highImpactNewsTimestamps?: number[];
  orderFlow?: OrderFlowSnapshot | null;
  orderFlowInput?: OrderFlowConfirmationInput | null;
  settings?: Partial<StrategySettings>;
  minNetRR?: number;
  maxWaitCandles?: number;
  displacementAtrMult?: number;
  now?: number;
}

export interface SniperEvalResult {
  signal: TradeSignal;
  snapshot: SniperMachineSnapshot;
}

const DEFAULT_MIN_NET_RR = 2.2;
const DEFAULT_MAX_WAIT_CANDLES = 4;
const DEFAULT_DISPLACEMENT_ATR_MULT = 1.5;
const NEWS_VETO_WINDOW_MS = 30 * 60 * 1000; // ±30 mins

function extractOrderFlowConfirmation(
  direction: 'LONG' | 'SHORT',
  candles: Candle[],
  orderFlow?: OrderFlowSnapshot | null,
  orderFlowInput?: OrderFlowConfirmationInput | null
): { confirmed: boolean; source: 'LIVE_ORDERFLOW' | 'CANDLE_PROXY'; reason: string } {
  const wantBull = direction === 'LONG';

  // 1. Explicit structured OrderFlowConfirmationInput (used by live connector & unit tests)
  if (orderFlowInput) {
    const cvdOk = wantBull ? orderFlowInput.cvdDivergence === 'BULLISH' : orderFlowInput.cvdDivergence === 'BEARISH';
    const absOk = wantBull ? orderFlowInput.absorptionSide === 'BUY' : orderFlowInput.absorptionSide === 'SELL';
    const imbOk = wantBull ? orderFlowInput.footprintImbalance === 'BUY' : orderFlowInput.footprintImbalance === 'SELL';
    if (cvdOk || absOk || imbOk) {
      const tags = [
        cvdOk ? 'CVD divergence' : '',
        absOk ? 'aggressive absorption' : '',
        imbOk ? 'footprint imbalance shift' : ''
      ].filter(Boolean);
      return {
        confirmed: true,
        source: 'LIVE_ORDERFLOW',
        reason: `OrderFlow confirmed (${tags.join(' + ')})`
      };
    }
    return {
      confirmed: false,
      source: 'LIVE_ORDERFLOW',
      reason: `OrderFlow veto: no ${direction} CVD divergence, absorption, or footprint imbalance`
    };
  }

  // 2. Live OrderFlowSnapshot from OrderFlowConnector
  if (orderFlow) {
    const cvdDelta = orderFlow.cvdUsd ?? 0;
    const spotPerpAligned =
      orderFlow.spotCvdUsd !== null && orderFlow.perpCvdUsd !== null
        ? (wantBull ? orderFlow.spotCvdUsd > 0 || orderFlow.perpCvdUsd > 0 : orderFlow.spotCvdUsd < 0 || orderFlow.perpCvdUsd < 0)
        : false;
    const imbMatch = wantBull ? orderFlow.bookImbalance >= 0.15 : orderFlow.bookImbalance <= -0.15;
    const deltaMatch = wantBull
      ? cvdDelta > 0 || orderFlow.buyVolumeUsd > orderFlow.sellVolumeUsd * 1.1
      : cvdDelta < 0 || orderFlow.sellVolumeUsd > orderFlow.buyVolumeUsd * 1.1;

    if (spotPerpAligned || imbMatch || deltaMatch) {
      const tags = [
        spotPerpAligned ? 'Spot/Perp CVD' : '',
        imbMatch ? `book imbalance ${(orderFlow.bookImbalance * 100).toFixed(0)}%` : '',
        deltaMatch ? 'CVD/volume shift' : ''
      ].filter(Boolean);
      return {
        confirmed: true,
        source: 'LIVE_ORDERFLOW',
        reason: `Live OrderFlow (${orderFlow.source}) confirmed (${tags.join(', ')})`
      };
    }
    return {
      confirmed: false,
      source: 'LIVE_ORDERFLOW',
      reason: `Live OrderFlow veto: microstructure not aligned for ${direction}`
    };
  }

  // 3. Causal candle-level volume-delta & wick absorption proxy (when live tick stream is unavailable)
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2] || last;
  const volSma = TechnicalIndicators.getVolumeSMA(candles, 20);
  const avgVol = volSma[volSma.length - 1] || last.volume || 1;
  const range = Math.max(1e-9, last.high - last.low);
  const lowerWick = Math.min(last.open, last.close) - last.low;
  const upperWick = last.high - Math.max(last.open, last.close);
  const rvol = last.volume / Math.max(1e-9, avgVol);

  if (wantBull) {
    const bullishClose = last.close > last.open && last.close > prev.low;
    const wickAbsorb = lowerWick / range >= 0.30;
    if ((bullishClose && rvol >= 1.05) || (wickAbsorb && last.close >= last.open)) {
      return {
        confirmed: true,
        source: 'CANDLE_PROXY',
        reason: `Candle delta/absorption proxy (RVOL ${rvol.toFixed(2)}x, lower wick ${((lowerWick / range) * 100).toFixed(0)}%)`
      };
    }
  } else {
    const bearishClose = last.close < last.open && last.close < prev.high;
    const wickAbsorb = upperWick / range >= 0.30;
    if ((bearishClose && rvol >= 1.05) || (wickAbsorb && last.close <= last.open)) {
      return {
        confirmed: true,
        source: 'CANDLE_PROXY',
        reason: `Candle delta/absorption proxy (RVOL ${rvol.toFixed(2)}x, upper wick ${((upperWick / range) * 100).toFixed(0)}%)`
      };
    }
  }

  return {
    confirmed: false,
    source: 'CANDLE_PROXY',
    reason: `Candle proxy veto: weak volume/absorption for ${direction}`
  };
}

function isWithinHighImpactNewsWindow(
  evalTimeMs: number,
  macroNews?: MacroNewsSnapshot | null,
  explicitTimestamps?: number[]
): string | null {
  for (const ts of explicitTimestamps || []) {
    if (Math.abs(evalTimeMs - ts) <= NEWS_VETO_WINDOW_MS) {
      return `High-impact macro news within ±30m (${new Date(ts).toISOString()})`;
    }
  }
  for (const item of macroNews?.headlines || []) {
    if (item.impactLevel === 'HIGH' && Math.abs(evalTimeMs - item.publishedAt) <= NEWS_VETO_WINDOW_MS) {
      return `High-impact news veto (±30m): ${item.title}`;
    }
  }
  return null;
}

/**
 * Phase 2: 4-Stage Sniper Entry State Machine
 * IDLE -> LIQUIDITY_SWEEP -> ORDERFLOW_CONFIRMED -> MSS_DISPLACEMENT -> LIMIT_RETEST_ARMED -> EXECUTED / EXPIRED
 */
export class SniperEntryEngine {
  private machines = new Map<string, SniperMachineSnapshot>();

  private key(symbol: string, timeframe: string): string {
    return `${symbol.toUpperCase()}::${timeframe}`;
  }

  getSnapshot(symbol: string, timeframe = '1h'): SniperMachineSnapshot | null {
    return this.machines.get(this.key(symbol, timeframe)) || null;
  }

  reset(symbol?: string, timeframe?: string): void {
    if (symbol && timeframe) {
      this.machines.delete(this.key(symbol, timeframe));
    } else {
      this.machines.clear();
    }
  }

  evaluate(params: SniperEvalParams): SniperEvalResult {
    const {
      symbol,
      timeframe = '1h',
      candles,
      macroNews = null,
      highImpactNewsTimestamps,
      orderFlow = null,
      orderFlowInput = null,
      settings = {},
      minNetRR = DEFAULT_MIN_NET_RR,
      maxWaitCandles = DEFAULT_MAX_WAIT_CANDLES,
      displacementAtrMult = DEFAULT_DISPLACEMENT_ATR_MULT
    } = params;

    const k = this.key(symbol, timeframe);
    const last = candles[candles.length - 1];
    const evalTime = params.now ?? last?.timestamp ?? Date.now();

    let snap: SniperMachineSnapshot = this.machines.get(k) || {
      symbol,
      timeframe,
      state: 'IDLE',
      armed: null,
      lastTransitionReason: 'Initialized IDLE',
      vetoReason: null,
      regimeReport: null,
      updatedAt: evalTime
    };

    const hold = (reason: string, vetoReason: string | null = null, diagnostics?: SetupDiagnostics): SniperEvalResult => {
      snap = {
        ...snap,
        vetoReason,
        lastTransitionReason: reason,
        updatedAt: evalTime
      };
      this.machines.set(k, snap);
      return {
        signal: {
          type: 'HOLD',
          price: last?.close ?? 0,
          timestamp: evalTime,
          reason,
          diagnostics
        },
        snapshot: snap
      };
    };

    if (!candles || candles.length < 40 || !last) {
      return hold('Insufficient candles for Sniper Entry Engine (< 40)', 'INSUFFICIENT_DATA');
    }

    // Reset terminal states back to IDLE for the next opportunity
    if (snap.state === 'EXECUTED' || snap.state === 'EXPIRED') {
      snap = { ...snap, state: 'IDLE', armed: null, vetoReason: null };
    }

    const atrArr = TechnicalIndicators.getATR(candles, 14);
    const atr = atrArr[atrArr.length - 1] || Math.max(1e-6, last.close * 0.005);
    const vwapArr = TechnicalIndicators.getSessionVWAP(candles);
    const vwapPt = vwapArr[vwapArr.length - 1] || { timestamp: evalTime, vwap: last.close, upper: last.close + atr, lower: last.close - atr };
    const vp = TechnicalIndicators.getVolumeProfile(candles.slice(-80), 24, 0.7);
    const sweeps = TechnicalIndicators.getLiquiditySweeps(candles, settings.liquidityLookback ?? 20);
    const structure = TechnicalIndicators.getMarketStructure(candles, 3, 2);
    const fvgs = TechnicalIndicators.getFairValueGaps(candles, 30);

    // Stage 1: Regime & Location Gate (Hard Veto)
    const regimeReport = MarketIntelligenceEngine.analyze(candles, symbol, {
      newsSnapshot: macroNews,
      sessionTimestampMs: evalTime
    });
    snap.regimeReport = regimeReport;

    const newsVeto = isWithinHighImpactNewsWindow(evalTime, macroNews, highImpactNewsTimestamps);
    if (newsVeto) {
      snap.state = 'IDLE';
      snap.armed = null;
      return hold(newsVeto, newsVeto);
    }

    if (regimeReport.atrPercentile < 25) {
      snap.state = 'IDLE';
      snap.armed = null;
      const msg = `Regime Veto: Low-volatility compression (ATR percentile ${regimeReport.atrPercentile}% < 25%)`;
      return hold(msg, msg);
    }

    if (regimeReport.regime === 'CHOP' || regimeReport.regime === 'LOW_VOLUME' || regimeReport.regime === 'UNFAVORABLE') {
      snap.state = 'IDLE';
      snap.armed = null;
      const msg = `Regime Veto: ${regimeReport.regime} (${regimeReport.blockReasons.join('; ') || 'unfavorable'})`;
      return hold(msg, msg);
    }

    // Session Range Location Gate (veto mid-range 40% equilibrium when seeking new setups)
    const sessionSlice = candles.slice(-Math.min(48, candles.length));
    const sessionHigh = Math.max(...sessionSlice.map(c => c.high));
    const sessionLow = Math.min(...sessionSlice.map(c => c.low));
    const sessionSpan = Math.max(1e-9, sessionHigh - sessionLow);
    const posInRange = (last.close - sessionLow) / sessionSpan;

    // If we already have an armed limit order, manage fill / expiry / missed-move first!
    if (snap.state === 'LIMIT_RETEST_ARMED' && snap.armed) {
      const armed = { ...snap.armed, candlesWaited: snap.armed.candlesWaited + 1 };
      const isLong = armed.direction === 'LONG';

      // Missed-move check: target liquidity hit before limit fill
      if ((isLong && last.high >= armed.takeProfit) || (!isLong && last.low <= armed.takeProfit)) {
        snap.state = 'EXPIRED';
        snap.armed = null;
        return hold(`Sniper EXPIRED: Target liquidity (${armed.takeProfit.toFixed(2)}) hit before limit fill`, 'MISSED_MOVE');
      }

      // Expiry check after N candles (default 4)
      if (armed.candlesWaited > armed.maxWaitCandles) {
        snap.state = 'EXPIRED';
        snap.armed = null;
        return hold(`Sniper EXPIRED: Unfilled limit order cancelled after ${armed.maxWaitCandles} candles`, 'LIMIT_EXPIRED');
      }

      // Check limit retest fill
      const touchedLimit = isLong
        ? last.low <= armed.limitEntryPrice && last.close > armed.stopLoss
        : last.high >= armed.limitEntryPrice && last.close < armed.stopLoss;

      if (touchedLimit) {
        const execPrice = armed.limitEntryPrice;
        snap.state = 'EXECUTED';
        snap.armed = armed;
        snap.vetoReason = null;
        snap.lastTransitionReason = `Sniper EXECUTED ${armed.direction} @ ${execPrice.toFixed(2)} (${armed.entryZoneLabel}, Net ${armed.netRiskReward.toFixed(2)}R)`;
        this.machines.set(k, snap);

        const signalType: SignalType = isLong ? 'BUY' : 'SELL';
        const diagnostics: SetupDiagnostics = {
          setupName: 'Sniper 4-Stage OrderFlow + SMC',
          score: 88,
          entryQuality: 'A+ ENTRY',
          isGreatEntry: true,
          structureState: isLong ? 'BULLISH_BOS' : 'BEARISH_BOS',
          structureEvent: structure.event,
          vwap: vwapPt.vwap,
          vwapUpper: vwapPt.upper,
          vwapLower: vwapPt.lower,
          sellSideLiquidity: sweeps.sellSideLiquidity,
          buySideLiquidity: sweeps.buySideLiquidity,
          sweepType: isLong ? 'BULLISH_SWEEP' : 'BEARISH_SWEEP',
          emaAligned: true,
          vwapReaction: true,
          liquiditySwept: true,
          wickConfirmed: true,
          rvolConfirmed: true,
          volumeProfile: vp,
          regime: regimeReport.regime,
          suggestedEntry: execPrice,
          suggestedStopLoss: armed.stopLoss,
          suggestedTakeProfit: armed.takeProfit
        };

        return {
          signal: {
            type: signalType,
            price: execPrice,
            timestamp: evalTime,
            reason: snap.lastTransitionReason,
            stopLoss: armed.stopLoss,
            takeProfit: armed.takeProfit,
            diagnostics
          },
          snapshot: snap
        };
      }

      snap.armed = armed;
      return hold(`Sniper LIMIT_RETEST_ARMED (${armed.direction} @ ${armed.limitEntryPrice.toFixed(2)}, wait ${armed.candlesWaited}/${armed.maxWaitCandles})`);
    }

    // Location Gate for new sweep/entry progression: reject mid-range equilibrium [0.30, 0.70]
    if (snap.state === 'IDLE' && posInRange > 0.30 && posInRange < 0.70) {
      return hold(`Location Veto: Price in mid-range equilibrium (${(posInRange * 100).toFixed(0)}% of session range)`, 'MID_RANGE_EQUILIBRIUM');
    }

    // Stage 2: Liquidity Sweep Detection (PDH/PDL, Session H/L, Equal H/L, VAH/VAL)
    const priorSlice = candles.slice(-Math.min(96, candles.length), -Math.min(24, candles.length));
    const pdh = priorSlice.length > 0 ? Math.max(...priorSlice.map(c => c.high)) : sessionHigh;
    const pdl = priorSlice.length > 0 ? Math.min(...priorSlice.map(c => c.low)) : sessionLow;

    const sslCandidates = [sweeps.sellSideLiquidity, pdl, vp?.val ?? 0].filter(v => Number.isFinite(v) && v > 0);
    const bslCandidates = [sweeps.buySideLiquidity, pdh, vp?.vah ?? 0].filter(v => Number.isFinite(v) && v > 0);
    const nearestSsl = Math.min(...sslCandidates);
    const nearestBsl = Math.max(...bslCandidates);

    const bullSweepDetected =
      sweeps.bullishSweep ||
      (last.low < nearestSsl && last.close > nearestSsl) ||
      (vp !== null && last.low <= vp.val && last.close > vp.val);
    const bearSweepDetected =
      sweeps.bearishSweep ||
      (last.high > nearestBsl && last.close < nearestBsl) ||
      (vp !== null && last.high >= vp.vah && last.close < vp.vah);

    let activeDirection: 'LONG' | 'SHORT' | null = snap.armed?.direction ?? null;
    let sweepLevel = snap.armed?.sweepLevel ?? 0;
    let sweepExtreme = snap.armed?.sweepExtremePrice ?? 0;

    if (snap.state === 'IDLE') {
      if (bullSweepDetected) {
        activeDirection = 'LONG';
        sweepLevel = nearestSsl;
        sweepExtreme = Math.min(last.low, nearestSsl);
        snap.state = 'LIQUIDITY_SWEEP';
        snap.armed = {
          direction: 'LONG',
          sweepLevel,
          sweepExtremePrice: sweepExtreme,
          orderFlowSource: 'CANDLE_PROXY',
          orderFlowReason: '',
          displacementCandleTs: 0,
          limitEntryPrice: 0,
          entryZoneLabel: '',
          stopLoss: 0,
          takeProfit: 0,
          netRiskReward: 0,
          grossRiskReward: 0,
          roundTripCostPerUnit: 0,
          armedAtCandleIdx: candles.length - 1,
          armedAtTs: evalTime,
          candlesWaited: 0,
          maxWaitCandles
        };
      } else if (bearSweepDetected) {
        activeDirection = 'SHORT';
        sweepLevel = nearestBsl;
        sweepExtreme = Math.max(last.high, nearestBsl);
        snap.state = 'LIQUIDITY_SWEEP';
        snap.armed = {
          direction: 'SHORT',
          sweepLevel,
          sweepExtremePrice: sweepExtreme,
          orderFlowSource: 'CANDLE_PROXY',
          orderFlowReason: '',
          displacementCandleTs: 0,
          limitEntryPrice: 0,
          entryZoneLabel: '',
          stopLoss: 0,
          takeProfit: 0,
          netRiskReward: 0,
          grossRiskReward: 0,
          roundTripCostPerUnit: 0,
          armedAtCandleIdx: candles.length - 1,
          armedAtTs: evalTime,
          candlesWaited: 0,
          maxWaitCandles
        };
      } else {
        return hold('Sniper IDLE: Waiting for external liquidity sweep (PDH/PDL, Session H/L, VAH/VAL)');
      }
    }

    if (!activeDirection || !snap.armed) {
      snap.state = 'IDLE';
      return hold('Sniper IDLE: No active sweep direction');
    }

    // Stage 3: Order Flow Confirmation Gate
    if (snap.state === 'LIQUIDITY_SWEEP') {
      const ofCheck = extractOrderFlowConfirmation(activeDirection, candles, orderFlow, orderFlowInput);
      if (!ofCheck.confirmed) {
        return hold(ofCheck.reason, ofCheck.reason);
      }
      snap.state = 'ORDERFLOW_CONFIRMED';
      snap.armed = {
        ...snap.armed,
        orderFlowSource: ofCheck.source,
        orderFlowReason: ofCheck.reason
      };
    }

    // Stage 4: MSS Displacement + Limit Retest Arming + >= 2.2R Net Expectancy Gate
    if (snap.state === 'ORDERFLOW_CONFIRMED' || snap.state === 'MSS_DISPLACEMENT') {
      const body = Math.abs(last.close - last.open);
      const isBull = activeDirection === 'LONG';
      const displacementOk = body >= atr * displacementAtrMult && (isBull ? last.close > last.open : last.close < last.open);
      const mssAligned = isBull
        ? structure.event === 'BOS_BULL' || structure.event === 'CHOCH_BULL' || last.close > candles[candles.length - 2].high
        : structure.event === 'BOS_BEAR' || structure.event === 'CHOCH_BEAR' || last.close < candles[candles.length - 2].low;

      if (!displacementOk || !mssAligned) {
        return hold(
          `Sniper ORDERFLOW_CONFIRMED: Waiting for ${activeDirection} MSS + displacement (body ${(body / Math.max(1e-9, atr)).toFixed(2)}x ATR < ${displacementAtrMult}x)`
        );
      }

      snap.state = 'MSS_DISPLACEMENT';

      // Optimal limit entry: FVG 50% midpoint -> OTE 0.65 -> OB open
      const matchingFvg = fvgs.find(f => !f.mitigated && f.type === (isBull ? 'BULLISH' : 'BEARISH'));
      let limitEntryPrice: number;
      let entryZoneLabel: string;
      if (matchingFvg) {
        limitEntryPrice = (matchingFvg.high + matchingFvg.low) / 2;
        entryZoneLabel = 'FVG 50%';
      } else {
        const legLow = Math.min(snap.armed.sweepExtremePrice, last.low);
        const legHigh = Math.max(snap.armed.sweepExtremePrice, last.high);
        limitEntryPrice = isBull
          ? legHigh - (legHigh - legLow) * 0.65
          : legLow + (legHigh - legLow) * 0.65;
        entryZoneLabel = 'OTE 0.65';
      }

      const atrBuffer = atr * 0.25;
      const stopLoss = isBull
        ? snap.armed.sweepExtremePrice - atrBuffer
        : snap.armed.sweepExtremePrice + atrBuffer;

      const target = isBull
        ? Math.max(nearestBsl, sweeps.buySideLiquidity, vp?.vah ?? 0, limitEntryPrice + Math.abs(limitEntryPrice - stopLoss) * 2.5)
        : Math.min(nearestSsl, sweeps.sellSideLiquidity, vp?.val ?? Number.MAX_SAFE_INTEGER, limitEntryPrice - Math.abs(limitEntryPrice - stopLoss) * 2.5);

      const costRates = resolveSymbolCostRates(symbol, settings);
      const costModel = new ExecutionCostModel(costRates);
      const effectiveSlipBps = costModel.estimateSlippageBps(limitEntryPrice, atr);
      const rtCostFrac = computeRoundTripCostFrac({
        feeBps: costRates.feeBps,
        slippageBps: effectiveSlipBps,
        spreadBps: costRates.spreadBps
      });
      const roundTripCostPerUnit = limitEntryPrice * rtCostFrac;

      const grossRisk = Math.abs(limitEntryPrice - stopLoss);
      const grossReward = Math.abs(target - limitEntryPrice);
      const netRisk = grossRisk + roundTripCostPerUnit * 0.5;
      const netReward = Math.max(0, grossReward - roundTripCostPerUnit);
      const grossRR = grossRisk > 0 ? grossReward / grossRisk : 0;
      const netRR = netRisk > 0 ? netReward / netRisk : 0;

      if (netRR < minNetRR) {
        snap.state = 'EXPIRED';
        snap.armed = null;
        const msg = `Pre-Trade R:R Veto: Net R:R ${netRR.toFixed(2)}R < ${minNetRR.toFixed(2)}R after fees/slippage`;
        return hold(msg, msg);
      }

      snap.state = 'LIMIT_RETEST_ARMED';
      snap.armed = {
        ...snap.armed,
        displacementCandleTs: evalTime,
        limitEntryPrice,
        entryZoneLabel,
        stopLoss,
        takeProfit: target,
        netRiskReward: Number(netRR.toFixed(2)),
        grossRiskReward: Number(grossRR.toFixed(2)),
        roundTripCostPerUnit,
        armedAtCandleIdx: candles.length - 1,
        armedAtTs: evalTime,
        candlesWaited: 0,
        maxWaitCandles
      };
      return hold(
        `Sniper LIMIT_RETEST_ARMED: ${activeDirection} @ ${limitEntryPrice.toFixed(2)} (${entryZoneLabel}) | SL ${stopLoss.toFixed(2)} | TP ${target.toFixed(2)} | Net ${netRR.toFixed(2)}R`
      );
    }

    return hold(`Sniper ${snap.state}`);
  }
}
