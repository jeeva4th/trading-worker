const test = require('node:test');
const assert = require('node:assert/strict');

const { LossAnalyzer } = require('../dist/engine/lossAnalyzer');
const { SniperEntryEngine } = require('../dist/engine/sniperEntryEngine');
const { HtfBiasVetoEngine } = require('../dist/agents/tradingCouncil');
const { RiskManager } = require('../dist/engine/riskManager');
const { evaluateStrictPromotionGate } = require('../dist/learning/optimizer');
const { StrategyQuarantineRegistry } = require('../dist/strategies');

function makeCandles(count, startPrice = 100, step = 0.2, startTs = Date.UTC(2026, 5, 1, 8, 0, 0)) {
  const out = [];
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const open = price;
    const wave = Math.sin(i * 0.45) * 0.8 + step;
    const close = Number((open + wave).toFixed(4));
    const high = Number((Math.max(open, close) + 0.65).toFixed(4));
    const low = Number((Math.min(open, close) - 0.65).toFixed(4));
    out.push({
      timestamp: startTs + i * 3600_000,
      open,
      high,
      low,
      close,
      volume: 1000 + (i % 5) * 150
    });
    price = close;
  }
  return out;
}

test('Phase 1: LossAnalyzer classifies Late Chasing, Stop Swept, Chop, and Cost Drag', () => {
  const baseTs = Date.UTC(2026, 5, 1, 14, 0, 0);
  const trades = [
    {
      entryTime: baseTs,
      exitTime: baseTs + 3600_000,
      symbol: 'BTC/USDT',
      entryPrice: 100,
      exitPrice: 99,
      amount: 1,
      pnl: -1.1,
      pnlPercent: -1.1,
      grossPnl: -1.0,
      feesPaid: 0.06,
      slippageCost: 0.04,
      type: 'LONG',
      exitReason: 'Stop Loss Hit',
      strategyId: 'trend',
      timeframe: '1h',
      regime: 'TRENDING_BULL',
      initialRisk: 1.0,
      rMultiple: -1.1,
      mfePercent: 0.05,
      maePercent: 1.1
    },
    {
      entryTime: baseTs + 7200_000,
      exitTime: baseTs + 10800_000,
      symbol: 'ETH/USDT',
      entryPrice: 200,
      exitPrice: 198,
      amount: 1,
      pnl: -2.2,
      pnlPercent: -1.1,
      grossPnl: -2.0,
      feesPaid: 0.12,
      slippageCost: 0.08,
      type: 'LONG',
      exitReason: 'Stop Loss Hit',
      strategyId: 'ema_vwap_liquidity',
      timeframe: '1h',
      regime: 'TRENDING_BULL',
      initialRisk: 2.0,
      rMultiple: -1.1,
      mfePercent: 0.95,
      maePercent: 1.05
    },
    {
      entryTime: baseTs + 14400_000,
      exitTime: baseTs + 18000_000,
      symbol: 'SOL/USDT',
      entryPrice: 50,
      exitPrice: 49.5,
      amount: 2,
      pnl: -1.1,
      pnlPercent: -1.1,
      grossPnl: -1.0,
      feesPaid: 0.06,
      slippageCost: 0.04,
      type: 'LONG',
      exitReason: 'Stop Loss Hit',
      strategyId: 'adaptive',
      timeframe: '15m',
      regime: 'CHOP',
      initialRisk: 0.5,
      rMultiple: -1.1,
      mfePercent: 0.2,
      maePercent: 1.1
    },
    {
      entryTime: baseTs + 21600_000,
      exitTime: baseTs + 25200_000,
      symbol: 'BTC/USDT',
      entryPrice: 100,
      exitPrice: 100.05,
      amount: 1,
      pnl: -0.05,
      pnlPercent: -0.05,
      grossPnl: 0.05,
      feesPaid: 0.06,
      slippageCost: 0.04,
      type: 'LONG',
      exitReason: 'Exit',
      strategyId: 'trend',
      timeframe: '1h',
      regime: 'TRENDING_BULL',
      initialRisk: 1.0,
      rMultiple: -0.05,
      mfePercent: 0.15,
      maePercent: 0.1
    }
  ];

  const audit = LossAnalyzer.audit(trades);
  assert.equal(audit.totalTrades, 4);
  assert.equal(audit.losingTrades, 4);
  assert.equal(audit.causeBreakdown.LATE_CHASING.count, 1);
  assert.equal(audit.causeBreakdown.STOP_TOO_TIGHT_SWEPT.count, 1);
  assert.equal(audit.causeBreakdown.COUNTER_TREND_CHOP.count, 1);
  assert.equal(audit.causeBreakdown.COST_DRAG_ERODED.count, 1);
  assert.ok(audit.totalCostDrag > 0);
  assert.ok(audit.byStrategy.trend);
  assert.ok(audit.byRegime.CHOP);
});

test('Phase 2: SniperEntryEngine enforces High-Impact News Veto and Mid-Range Location Veto', () => {
  const candles = makeCandles(60, 100, 0.1);
  const lastTs = candles[candles.length - 1].timestamp;
  const engine = new SniperEntryEngine();

  // High-impact news within ±30m -> hard veto
  const newsVetoRes = engine.evaluate({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles,
    highImpactNewsTimestamps: [lastTs - 10 * 60_000],
    now: lastTs
  });
  assert.equal(newsVetoRes.signal.type, 'HOLD');
  assert.match(newsVetoRes.snapshot.vetoReason || '', /High-impact macro news/i);

  // Mid-range equilibrium veto (ensure ATR percentile >= 30% so Regime Gate passes and Location Gate fires)
  const midCandles = makeCandles(60, 100, 0.45);
  const slice = midCandles.slice(-48);
  const sHigh = Math.max(...slice.map(c => c.high));
  const sLow = Math.min(...slice.map(c => c.low));
  const midPrice = (sHigh + sLow) / 2;
  // Give the last 5 bars wider range so ATR percentile > 30%, while last bar closes at midPrice
  for (let i = midCandles.length - 5; i < midCandles.length - 1; i++) {
    midCandles[i] = {
      ...midCandles[i],
      high: midCandles[i].high + 2.5,
      low: midCandles[i].low - 2.5
    };
  }
  midCandles[midCandles.length - 1] = {
    ...midCandles[midCandles.length - 1],
    open: midPrice - 0.5,
    close: midPrice,
    high: midPrice + 3.0,
    low: midPrice - 3.0,
    volume: 2500
  };
  const locRes = engine.evaluate({
    symbol: 'ETH/USDT',
    timeframe: '1h',
    candles: midCandles,
    now: midCandles[midCandles.length - 1].timestamp
  });
  assert.equal(locRes.signal.type, 'HOLD');
  assert.equal(locRes.snapshot.vetoReason, 'MID_RANGE_EQUILIBRIUM');
});

test('Phase 2: SniperEntryEngine state machine transitions Sweep -> OrderFlow -> Armed -> Executed & rejects < 2.2R', () => {
  // Downtrending/pullback candles from 115 down to ~100 so sessionHigh is ~116 and sessionLow is ~99
  const candles = makeCandles(65, 115, -0.22);
  const engine = new SniperEntryEngine();

  const allLow = Math.min(...candles.map(c => c.low));
  const sweepTs = candles[candles.length - 1].timestamp + 3600_000;
  // Bar 1: Sweep below all prior lows (PDL/SSL/VAL) and close near bottom 15% of range
  const sweepBar = {
    timestamp: sweepTs,
    open: allLow + 0.2,
    high: allLow + 1.0,
    low: allLow - 1.6,
    close: allLow + 0.4,
    volume: 3200
  };
  const withSweep = [...candles, sweepBar];

  // Without OrderFlow confirmation -> stays in LIQUIDITY_SWEEP
  const ofVeto = engine.evaluate({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles: withSweep,
    orderFlowInput: { cvdDivergence: 'NONE', absorptionSide: 'NONE', footprintImbalance: 'NONE' },
    now: sweepTs
  });
  assert.equal(ofVeto.signal.type, 'HOLD');
  assert.equal(ofVeto.snapshot.state, 'LIQUIDITY_SWEEP');

  // Bar 2: Displacement candle + OrderFlow confirmation -> arms LIMIT_RETEST_ARMED
  const dispTs = sweepTs + 3600_000;
  const dispBar = {
    timestamp: dispTs,
    open: allLow + 0.4,
    high: allLow + 4.2,
    low: allLow + 0.3,
    close: allLow + 4.0,
    volume: 4500
  };
  const withDisp = [...withSweep, dispBar];
  const armedRes = engine.evaluate({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles: withDisp,
    orderFlowInput: { cvdDivergence: 'BULLISH', absorptionSide: 'BUY', footprintImbalance: 'BUY' },
    minNetRR: 2.2,
    now: dispTs
  });
  assert.equal(armedRes.signal.type, 'HOLD');
  assert.equal(armedRes.snapshot.state, 'LIMIT_RETEST_ARMED');
  assert.ok(armedRes.snapshot.armed);
  assert.ok(armedRes.snapshot.armed.netRiskReward >= 2.2);

  // Bar 3: Retests limitEntryPrice -> EXECUTED BUY signal
  const limitPrice = armedRes.snapshot.armed.limitEntryPrice;
  const retestBar = {
    timestamp: dispTs + 3600_000,
    open: limitPrice + 0.5,
    high: limitPrice + 0.8,
    low: limitPrice - 0.1,
    close: limitPrice + 0.4,
    volume: 1800
  };
  const execRes = engine.evaluate({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles: [...withDisp, retestBar],
    now: retestBar.timestamp
  });
  assert.equal(execRes.signal.type, 'BUY');
  assert.equal(execRes.snapshot.state, 'EXECUTED');

  // Pre-Trade R:R rejection when minNetRR is impossibly high (e.g. 50R)
  const rejectEngine = new SniperEntryEngine();
  rejectEngine.evaluate({
    symbol: 'SOL/USDT',
    timeframe: '1h',
    candles: withSweep,
    orderFlowInput: { cvdDivergence: 'BULLISH' },
    minNetRR: 50,
    now: sweepTs
  });
  const rrReject = rejectEngine.evaluate({
    symbol: 'SOL/USDT',
    timeframe: '1h',
    candles: withDisp,
    orderFlowInput: { cvdDivergence: 'BULLISH' },
    minNetRR: 50,
    now: dispTs
  });
  assert.equal(rrReject.signal.type, 'HOLD');
  assert.equal(rrReject.snapshot.state, 'EXPIRED');
  assert.match(rrReject.snapshot.vetoReason || '', /Pre-Trade R:R Veto/);
});

test('Phase 3: HtfBiasVetoEngine enforces confidence >= 70 and directional veto', () => {
  const engine = new HtfBiasVetoEngine();
  const now = Date.now();
  engine.setCachedContext({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    htfBias: 'SHORT_ONLY',
    confidence: 82,
    keyInvalidationLevel: 105000,
    macroVetoReason: null,
    updatedAt: now,
    expiresAt: now + 3600_000
  });

  const cached = engine.getCachedContext('BTC/USDT', '1h', now);
  assert.ok(cached);
  const longCheck = HtfBiasVetoEngine.checkDirectionalAllowed('LONG', cached);
  assert.equal(longCheck.allowed, false);
  const shortCheck = HtfBiasVetoEngine.checkDirectionalAllowed('SHORT', cached);
  assert.equal(shortCheck.allowed, true);

  // Confidence < 70 enforces NO_TRADE
  const lowConfCheck = HtfBiasVetoEngine.checkDirectionalAllowed('SHORT', {
    ...cached,
    confidence: 65
  });
  assert.equal(lowConfCheck.allowed, false);
});

test('Phase 4: RiskManager enforces Daily Loss Lockout, Consecutive-Loss Cooldown, 3/day/symbol, DD Throttle, and Correlation Guard', () => {
  const day1 = Date.UTC(2026, 5, 1, 10, 0, 0);
  const rm = new RiskManager({
    riskPerTradePercent: 0.5,
    maxDailyLossPercent: 2.0,
    maxConsecutiveLosses: 2,
    maxDailyTradesPerSymbol: 3,
    maxOpenPositions: 3,
    maxPortfolioHeatPercent: 3.0,
    maxCorrelatedRiskPercent: 1.0,
    lossCooldownMinutes: 60
  }, 10000, undefined, day1);

  // 1. Daily loss lockout at -2.0%
  assert.equal(rm.shouldFlattenOnDailyLoss(9790, day1), true);
  const lockedEntry = rm.evaluateEntry({
    symbol: 'BTC/USDT',
    side: 'LONG',
    entryPrice: 100,
    stopLoss: 98,
    takeProfit: 105,
    currentEquity: 9790,
    openPositions: [],
    now: day1
  });
  assert.equal(lockedEntry.allowed, false);
  assert.ok(lockedEntry.reasons.some(r => r.includes('daily loss limit')));

  // 2. Consecutive-loss cooldown (2 losses)
  const day2 = Date.UTC(2026, 5, 2, 10, 0, 0);
  rm.rollDayIfNeeded(10000, day2);
  rm.recordTradeClosed(-50, 9950, day2 + 1000);
  rm.recordTradeClosed(-50, 9900, day2 + 2000);
  const cooldownEntry = rm.evaluateEntry({
    symbol: 'BTC/USDT',
    side: 'LONG',
    entryPrice: 100,
    stopLoss: 98,
    takeProfit: 105,
    currentEquity: 9900,
    openPositions: [],
    now: day2 + 5000
  });
  assert.equal(cooldownEntry.allowed, false);
  assert.ok(cooldownEntry.reasons.some(r => r.includes('consecutive losses')));

  // 3. Max 3 trades per instrument per day
  const day3 = Date.UTC(2026, 5, 3, 10, 0, 0);
  const rm3 = new RiskManager({ maxDailyTradesPerSymbol: 3, maxOpenPositions: 3 }, 10000, undefined, day3);
  rm3.recordTradeOpened(10000, day3, 'BTC/USDT');
  rm3.recordTradeOpened(10000, day3 + 1000, 'BTC/USDT');
  rm3.recordTradeOpened(10000, day3 + 2000, 'BTC/USDT');
  const capEntry = rm3.evaluateEntry({
    symbol: 'BTC/USDT',
    side: 'LONG',
    entryPrice: 100,
    stopLoss: 98,
    takeProfit: 105,
    currentEquity: 10000,
    openPositions: [],
    now: day3 + 3000
  });
  assert.equal(capEntry.allowed, false);
  assert.ok(capEntry.reasons.some(r => r.includes('Max daily trades per instrument')));

  // 4. Drawdown throttling (0.5% -> 0.25% at >= 3% DD)
  assert.equal(rm3.getEffectiveRiskPercent(10000), 0.5);
  assert.equal(rm3.getEffectiveRiskPercent(9650), 0.25);

  // 5. Correlation Exposure Guard (> 1.0% combined risk in CRYPTO_MAJOR)
  const corrEntry = rm3.evaluateEntry({
    symbol: 'ETH/USDT',
    side: 'LONG',
    entryPrice: 2000,
    stopLoss: 1950,
    takeProfit: 2150,
    currentEquity: 10000,
    openPositions: [{
      symbol: 'BTC/USDT',
      side: 'LONG',
      entryPrice: 50000,
      amount: 0.08,
      entryTime: day3,
      stopLoss: 49000 // $80 risk = 0.8% of $10,000
    }],
    now: day3 + 4000
  });
  assert.equal(corrEntry.allowed, false);
  assert.ok(corrEntry.reasons.some(r => r.includes('Correlation Exposure Guard')));
});

test('Phase 5: Strict Promotion Gate & Strategy Quarantine Registry', () => {
  const failingGate = evaluateStrictPromotionGate({
    symbol: 'BTC/USDT',
    strategyName: 'Test',
    initialBalance: 10000,
    finalBalance: 10500,
    totalPnl: 500,
    totalPnlPercent: 5,
    totalTrades: 45,
    winningTrades: 25,
    losingTrades: 20,
    winRate: 55.5,
    profitFactor: 1.35,
    maxDrawdownPercent: 11.2,
    sharpeRatio: 1.1,
    sortinoRatio: 1.3,
    calmarRatio: 0.5,
    expectancy: 11,
    avgWin: 50,
    avgLoss: 37,
    totalFeesPaid: 10,
    totalSlippageCost: 5,
    trades: [{ rMultiple: 0.1 }],
    equityCurve: []
  }, 100);
  assert.equal(failingGate.passed, false);
  assert.equal(failingGate.failures.length, 4);

  const quarantine = new StrategyQuarantineRegistry();
  const negTrades = Array.from({ length: 20 }, (_, i) => ({
    entryTime: i * 1000,
    exitTime: i * 1000 + 500,
    entryPrice: 100,
    exitPrice: 99,
    amount: 1,
    pnl: -10,
    pnlPercent: -1,
    type: 'LONG',
    exitReason: 'SL',
    strategyId: 'trend',
    rMultiple: -0.5
  }));
  const qRes = quarantine.evaluateRollingExpectancy('trend', negTrades, 20);
  assert.equal(qRes.quarantined, true);
  assert.equal(qRes.newlyTriggered, true);
  assert.equal(quarantine.isQuarantined('trend'), true);
});

test('Terminal Parity: Canonical Instrument Registry & CandleSync enforce TV venue parity and staleness', () => {
  const { resolveInstrument, listCanonicalInstruments } = require('../dist/config/instruments');
  const { reconcileCandles, CandleSyncService } = require('../dist/connectors/candleSync');

  // 1. Gold parity: BINANCE:XAUUSDT.P matches Binance Futures XAU/USDT:USDT (never OANDA:XAUUSD mismatch)
  const gold = resolveInstrument('XAU/USD');
  assert.equal(gold.canonicalId, 'XAU-USDT-PERP');
  assert.equal(gold.ccxtSymbol, 'XAU/USDT:USDT');
  assert.equal(gold.tvSymbol, 'BINANCE:XAUUSDT.P');
  assert.equal(gold.marketType, 'binance_futures');

  // 2. India NSE parity: Asia/Kolkata 09:15-15:30
  const nifty = resolveInstrument('NIFTY50');
  assert.equal(nifty.canonicalId, 'NIFTY50-IDX');
  assert.equal(nifty.timezone, 'Asia/Kolkata');
  assert.equal(nifty.sessionHours.open, '09:15');
  assert.equal(nifty.sessionHours.close, '15:30');
  assert.equal(nifty.tvSymbol, 'NSE:NIFTY');

  // Every instrument in registry has non-empty tvSymbol, ccxtSymbol, tickSize > 0
  for (const inst of listCanonicalInstruments()) {
    assert.ok(inst.tvSymbol && inst.ccxtSymbol && inst.tickSize > 0);
  }

  // 3. Monotonic deduplication + gap detection
  const baseMs = Date.UTC(2026, 5, 1, 0, 0, 0);
  const reconciled = reconcileCandles([
    { timestamp: baseMs + 7200_000, open: 102, high: 103, low: 101, close: 102.5, volume: 10 },
    { timestamp: baseMs, open: 100, high: 101, low: 99, close: 100.5, volume: 10 },
    { timestamp: baseMs, open: 100, high: 101, low: 99, close: 100.8, volume: 12 } // duplicate
  ], '1h');
  assert.equal(reconciled.candles.length, 2);
  assert.equal(reconciled.candles[0].close, 100.8);
  assert.equal(reconciled.gapCount, 1);

  // 4. Staleness detection (> 3s for crypto)
  const sync = new CandleSyncService();
  const staleReport = sync.buildParityReport({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    candles: reconciled.candles,
    fetchLatencyMs: 3500,
    now: baseMs + 7200_000 + 10_000
  });
  assert.equal(staleReport.stale, true);
  assert.equal(staleReport.parityStatus, 'STALE');
});

test('ML Entry Gate: Feature extraction, Conformal/HMM/Probability hard gating, and ExecutionEngine veto', async () => {
  const { extractSetupFeatures } = require('../dist/engine/setupDatasetLogger');
  const { MlEntryGate } = require('../dist/intelligence/mlEntryGate');
  const { ExecutionEngine } = require('../dist/engine/executionEngine');

  const candles = makeCandles(65, 100, 0.25);
  const last = candles[candles.length - 1];
  const vec = extractSetupFeatures({
    symbol: 'BTC/USDT',
    timeframe: '1h',
    strategyId: 'ema_vwap_liquidity',
    candles,
    signal: { type: 'BUY', price: last.close, timestamp: last.timestamp, reason: 'Test', stopLoss: last.close - 2, takeProfit: last.close + 5 }
  });
  assert.ok(vec);
  assert.ok(typeof vec.distToVwapAtr === 'number');
  assert.ok(typeof vec.kaufmanEfficiencyRatio === 'number');
  assert.ok(typeof vec.atrPercentile100 === 'number');

  const gate = new MlEntryGate({ enabled: true, serviceUrl: 'http://127.0.0.1:59999', timeoutMs: 25, failClosedInLiveMode: true });

  // 1. Offline / timeout -> defaults to NO_TRADE (approve: false)
  const offlinePred = await gate.predictEntry(vec);
  assert.equal(offlinePred.approve, false);
  assert.equal(offlinePred.fallbackUsed, true);
  assert.equal(offlinePred.recommendedSizeMultiplier, 0);

  // 2. Rejects WHIPLASH regime even with high probability
  const whiplash = gate.evaluatePrediction({
    approve: true,
    winProbability: 0.78,
    conformalUncertainty: 0.2,
    regimeState: 'WHIPLASH',
    recommendedSizeMultiplier: 1.1,
    topDrivers: [],
    latencyMs: 1.2
  });
  assert.equal(whiplash.approve, false);

  // 3. Rejects high conformal uncertainty or low probability
  const lowProb = gate.evaluatePrediction({
    approve: true,
    winProbability: 0.55,
    conformalUncertainty: 0.3,
    regimeState: 'TREND',
    recommendedSizeMultiplier: 1.0,
    topDrivers: [],
    latencyMs: 1.1
  });
  assert.equal(lowProb.approve, false);

  // 4. ExecutionEngine enforces hard ML veto
  const exec = new ExecutionEngine(1000);
  const res = exec.executeOpen({
    symbol: 'BTC/USDT',
    side: 'LONG',
    rawPrice: 100,
    quantity: 1,
    availableCash: 10000,
    atr: 1.5,
    stopLoss: 98,
    takeProfit: 105,
    reason: 'Test',
    mlGateDecision: whiplash
  }, {});
  assert.equal(res.executed, false);
  assert.equal(res.order.status, 'REJECTED');
  assert.match(res.order.rejectionReason || '', /ML Entry Gate Veto/);
});
