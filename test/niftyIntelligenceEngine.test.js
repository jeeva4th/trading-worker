const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nifty-intel-test-'));
process.env.DATA_DIR = tmpDir;

const {
  classifyBreadthRegime5,
  computeEnhancedBreadth,
  computeEnhancedContribution,
  computeTimeframeFeaturesFromCandles,
  detectNiftyDivergences,
  evaluateNiftySignalConfirmation,
  IndianIntelligenceStore,
  isFeatureSetValid,
  NiftyUniverseManager,
  resolveSourceType,
  runNiftyIntelligenceResearchBacktest
} = require('../dist/india');

function makeFeature(symbol, sector, weight, changePercent, opts = {}) {
  const price = opts.price ?? 1000 * (1 + changePercent / 100);
  const vwap = opts.vwap ?? (changePercent >= 0 ? price * 0.995 : price * 1.005);
  const ema9 = opts.ema9 ?? (changePercent >= 0 ? price * 0.994 : price * 1.006);
  const ema20 = opts.ema20 ?? (changePercent >= 0 ? price * 0.99 : price * 1.01);
  const ema50 = opts.ema50 ?? (changePercent >= 0 ? price * 0.98 : price * 1.02);
  const ema200 = opts.ema200 ?? (changePercent >= 0 ? price * 0.95 : price * 1.05);

  return {
    symbol,
    name: `${symbol} Ltd`,
    sector,
    weight,
    lastPrice: opts.lastPrice !== undefined ? opts.lastPrice : price,
    prevClose: 1000,
    changePercent,
    dayHigh: opts.dayHigh ?? price * 1.001,
    dayLow: opts.dayLow ?? price * 0.99,
    volume: opts.volume ?? 1_000_000,
    rvol: opts.rvol !== undefined ? opts.rvol : 1.5,
    intradayVwap: vwap,
    timeframes: {
      '5m': {
        timeframe: '5m',
        open: 1000,
        high: price * 1.002,
        low: price * 0.995,
        close: price,
        volume: 50_000,
        vwap,
        atr14: 10,
        rsi14: 55,
        adx14: 25,
        rvol: opts.rvol ?? 1.5,
        ema9,
        ema20,
        ema50,
        ema200,
        timestamp: Date.now(),
        is_stale: Boolean(opts.is_stale)
      },
      '1d': {
        timeframe: '1d',
        open: 1000,
        high: price * 1.002,
        low: price * 0.995,
        close: price,
        volume: 1_000_000,
        vwap,
        atr14: 18,
        rsi14: 58,
        adx14: 24,
        rvol: opts.rvol ?? 1.5,
        ema9,
        ema20,
        ema50,
        ema200,
        timestamp: Date.now(),
        is_stale: Boolean(opts.is_stale)
      }
    },
    timestamp: opts.timestamp !== undefined ? opts.timestamp : Date.now(),
    is_stale: Boolean(opts.is_stale),
    source_type: opts.source_type || 'VERIFIED_EXCHANGE'
  };
}

test('Index-point contribution math, share of move, and Heavyweight Concentration Risk', () => {
  const features = [
    makeFeature('HDFCBANK', 'Banking', 50, 2.0),
    makeFeature('RELIANCE', 'Oil & Gas', 30, 1.0),
    makeFeature('INFY', 'IT', 10, -1.0),
    makeFeature('TCS', 'IT', 10, -0.5)
  ];
  // Index at 25000:
  // HDFCBANK: (50/100)*2.0% = +1.00%pt -> +250 pts
  // RELIANCE: (30/100)*1.0% = +0.30%pt -> +75 pts
  // INFY: (10/100)*-1.0% = -0.10%pt -> -25 pts
  // TCS: (10/100)*-0.5% = -0.05%pt -> -12.5 pts
  const report = computeEnhancedContribution(features, 25000, 1.15, 55);
  assert.equal(report.is_stale, false);
  assert.equal(report.top5Positive[0].symbol, 'HDFCBANK');
  assert.equal(report.top5Positive[0].estimated_index_points, 250);
  assert.equal(report.top5Negative[0].symbol, 'INFY');
  assert.equal(report.top5Negative[0].estimated_index_points, -25);
  assert.equal(report.totalEstimatedPoints, 287.5);
  assert.equal(report.heavyweightConcentrationRisk.detected, true);
  assert.ok(report.heavyweightConcentrationRisk.top3SharePct >= 55);
});

test('Breadth Engine computes 0-100 score, 5 regimes, VWAP/EMA percentages, and sector A/D', () => {
  const bullFeatures = Array.from({ length: 20 }, (_, i) =>
    makeFeature(`BULL${i}`, i % 2 === 0 ? 'Banking' : 'IT', 5, 1.4, { rvol: 1.8 })
  );
  const bullBreadth = computeEnhancedBreadth(bullFeatures);
  assert.equal(bullBreadth.advances, 20);
  assert.equal(bullBreadth.declines, 0);
  assert.equal(bullBreadth.pctAboveVwap, 100);
  assert.equal(bullBreadth.pctAboveEma9, 100);
  assert.equal(bullBreadth.pctAboveEma200, 100);
  assert.ok(bullBreadth.breadthStrengthScore >= 75);
  assert.equal(bullBreadth.breadthRegime, 'Strong Bullish Breadth');
  assert.equal(bullBreadth.sectorBreadth.length, 2);

  assert.equal(classifyBreadthRegime5(80), 'Strong Bullish Breadth');
  assert.equal(classifyBreadthRegime5(62), 'Moderate Bullish Breadth');
  assert.equal(classifyBreadthRegime5(50), 'Neutral/Mixed Breadth');
  assert.equal(classifyBreadthRegime5(30), 'Moderate Bearish Breadth');
  assert.equal(classifyBreadthRegime5(15), 'Strong Bearish Breadth');
});

test('Divergence Detection Engine triggers all 8 rules (A-H) accurately', () => {
  const weakBreadthFeatures = [
    makeFeature('HDFCBANK', 'Banking', 40, 2.2),
    makeFeature('RELIANCE', 'Oil & Gas', 30, 1.5),
    ...Array.from({ length: 18 }, (_, i) => makeFeature(`WEAK${i}`, 'Auto', 1.66, -0.8))
  ];
  const weakBreadth = computeEnhancedBreadth(weakBreadthFeatures);
  const weakContrib = computeEnhancedContribution(weakBreadthFeatures, 24000, 0.65);

  // Rules A, C, F (bull trap), H
  const divsBear = detectNiftyDivergences({
    niftyChangePct: 0.65,
    niftyAtIntradayHigh: true,
    niftyBreakout: 'UP',
    niftyRvol: 1.2,
    breadth: weakBreadth,
    contribution: weakContrib
  });
  const codesBear = divsBear.map(d => d.type);
  assert.ok(codesBear.includes('A'), 'Expected Divergence A');
  assert.ok(codesBear.includes('C'), 'Expected Divergence C');
  assert.ok(codesBear.includes('F'), 'Expected Divergence F');
  assert.ok(codesBear.includes('H'), 'Expected Divergence H');

  // Rules B, D, E (confirmed upside breakout)
  const strongBreadthFeatures = [
    makeFeature('HDFCBANK', 'Banking', 40, -1.5),
    makeFeature('RELIANCE', 'Oil & Gas', 30, -1.0),
    ...Array.from({ length: 18 }, (_, i) => makeFeature(`STR${i}`, 'IT', 1.66, 1.2))
  ];
  const strongBreadth = computeEnhancedBreadth(strongBreadthFeatures);
  const strongContrib = computeEnhancedContribution(strongBreadthFeatures, 24000, -0.4);
  const divsBull = detectNiftyDivergences({
    niftyChangePct: -0.4,
    breadth: strongBreadth,
    contribution: strongContrib
  });
  const codesBull = divsBull.map(d => d.type);
  assert.ok(codesBull.includes('B'), 'Expected Divergence B');
  assert.ok(codesBull.includes('D'), 'Expected Divergence D');

  const divsExp = detectNiftyDivergences({
    niftyChangePct: 0.9,
    niftyBreakout: 'UP',
    niftyRvol: 1.4,
    breadth: computeEnhancedBreadth(Array.from({ length: 20 }, (_, i) => makeFeature(`E${i}`, 'IT', 5, 1.5))),
    contribution: weakContrib
  });
  assert.ok(divsExp.some(d => d.type === 'E'), 'Expected Divergence E');

  // Rule G: Early sector rotation while NIFTY flat
  const divsRot = detectNiftyDivergences({
    niftyChangePct: 0.08,
    breadth: strongBreadth,
    contribution: strongContrib,
    sectorLeaders: [
      { sector: 'IT', changePct: 1.8, rsVsNifty: 1.72, momentumScore: 45 },
      { sector: 'Metal', changePct: -0.9, rsVsNifty: -0.98, momentumScore: -25 }
    ]
  });
  assert.ok(divsRot.some(d => d.type === 'G'), 'Expected Divergence G');
});

test('Data validation rejects stale/missing data and tags VERIFIED_EXCHANGE vs DELAYED_PUBLIC vs DERIVED_ESTIMATE', () => {
  const staleFeat = makeFeature('TCS', 'IT', 4, 1.0, { is_stale: true });
  const zeroPriceFeat = makeFeature('INFY', 'IT', 6, 1.0, { lastPrice: 0 });
  assert.equal(isFeatureSetValid(staleFeat), false);
  assert.equal(isFeatureSetValid(zeroPriceFeat), false);

  const breadthFromStale = computeEnhancedBreadth([staleFeat, zeroPriceFeat]);
  assert.equal(breadthFromStale.is_stale, true);
  assert.equal(breadthFromStale.totalTracked, 0);

  assert.equal(resolveSourceType('NSE_OFFICIAL', 'REALTIME'), 'VERIFIED_EXCHANGE');
  assert.equal(resolveSourceType('YAHOO_FINANCE', 'DELAYED'), 'DELAYED_PUBLIC');
  assert.equal(resolveSourceType('COMPUTED', 'DELAYED'), 'DERIVED_ESTIMATE');

  const mtf = computeTimeframeFeaturesFromCandles(
    Array.from({ length: 30 }, (_, i) => ({
      timestamp: Date.now() - (30 - i) * 300_000,
      open: 100 + i,
      high: 102 + i,
      low: 99 + i,
      close: 101 + i,
      volume: 10000
    })),
    '5m',
    false
  );
  assert.ok(mtf && mtf.vwap != null && mtf.atr14 != null && mtf.rsi14 != null);
});

test('Universe Manager reconstructs historical constituents without survivorship bias', () => {
  const mgr = new NiftyUniverseManager();
  mgr.recordRevision({
    effectiveDate: '2026-06-01',
    action: 'ADD',
    symbol: 'NEWCO',
    newWeight: 1.2
  });
  mgr.recordRevision({
    effectiveDate: '2026-06-01',
    action: 'REMOVE',
    symbol: 'OLDCO',
    name: 'Old Co Ltd',
    sector: 'Metal',
    previousWeight: 1.1,
    newWeight: 0
  });
  const before = mgr.getUniverseAsOf('2026-05-15');
  assert.equal(before.some(c => c.symbol === 'NEWCO'), false);
  assert.equal(before.some(c => c.symbol === 'OLDCO'), true);
});

test('Signal Confirmation enriches FVG/BOS/Breakout and permits independently confirmed countertrend setups', () => {
  const bullFeatures = Array.from({ length: 20 }, (_, i) => makeFeature(`S${i}`, 'Banking', 5, 1.2));
  const breadth = computeEnhancedBreadth(bullFeatures);
  const contribution = computeEnhancedContribution(bullFeatures, 24500, 1.1);
  const snapshot = {
    snapshotId: 'SNAP_TEST_1',
    timestamp: Date.now(),
    is_stale: false,
    niftyLevel: 24500,
    niftyChangePct: 1.1,
    indiaVix: 13.5,
    breadth,
    contribution,
    divergences: [],
    sectorLeaders: [{ sector: 'Banking', changePct: 1.4, rsVsNifty: 0.3, momentumScore: 40 }],
    relativeStrengthLeaders: [],
    relativeStrengthLaggards: [],
    institutionalContext: {
      fiiNetCr: { value: 1200, source_type: 'VERIFIED_EXCHANGE', as_of_timestamp: Date.now(), is_stale: false },
      diiNetCr: { value: 800, source_type: 'VERIFIED_EXCHANGE', as_of_timestamp: Date.now(), is_stale: false },
      pcrOi: { value: 1.25, source_type: 'VERIFIED_EXCHANGE', as_of_timestamp: Date.now(), is_stale: false },
      indiaVix: { value: 13.5, source_type: 'VERIFIED_EXCHANGE', as_of_timestamp: Date.now(), is_stale: false },
      futuresBuildup: { value: 'LONG_BUILDUP', source_type: 'VERIFIED_EXCHANGE', as_of_timestamp: Date.now(), is_stale: false },
      largeDealsCount: 2
    },
    narrativeSummary: 'Bullish breadth test',
    workerTimingsMs: {}
  };

  const alignedLong = evaluateNiftySignalConfirmation(snapshot, {
    signalType: 'BOS',
    direction: 'LONG',
    sector: 'Banking'
  });
  assert.equal(alignedLong.allowed, true);
  assert.equal(alignedLong.counter_regime, false);
  assert.ok(alignedLong.bullish_score >= 75);

  const counterShort = evaluateNiftySignalConfirmation(snapshot, {
    signalType: 'FVG',
    direction: 'SHORT',
    independentlyConfirmed: true
  });
  assert.equal(counterShort.counter_regime, true);
  assert.ok(counterShort.headwind_penalty > 0);
  assert.equal(counterShort.allowed, true, 'Countertrend setup with independent confirmation must not be hard-blocked');

  const staleBlocked = evaluateNiftySignalConfirmation({ ...snapshot, is_stale: true }, {
    signalType: 'BREAKOUT',
    direction: 'LONG'
  });
  assert.equal(staleBlocked.allowed, false);
  assert.equal(staleBlocked.is_stale, true);
});

test('Historical session replay persistence and walk-forward Indian cost backtester work end-to-end', () => {
  const store = new IndianIntelligenceStore();
  const features = Array.from({ length: 15 }, (_, i) => makeFeature(`R${i}`, 'IT', 6.66, 0.8));
  const breadth = computeEnhancedBreadth(features);
  const contribution = computeEnhancedContribution(features, 24200, 0.8);
  store.appendNiftySnapshot({
    snapshotId: 'REPLAY_1',
    timestamp: 1700000000000,
    is_stale: false,
    niftyLevel: 24200,
    niftyChangePct: 0.8,
    indiaVix: 14,
    breadth,
    contribution,
    divergences: [],
    sectorLeaders: [],
    relativeStrengthLeaders: [],
    relativeStrengthLaggards: [],
    institutionalContext: {
      fiiNetCr: { value: null, source_type: 'DELAYED_PUBLIC', as_of_timestamp: 1700000000000, is_stale: true },
      diiNetCr: { value: null, source_type: 'DELAYED_PUBLIC', as_of_timestamp: 1700000000000, is_stale: true },
      pcrOi: { value: null, source_type: 'DELAYED_PUBLIC', as_of_timestamp: 1700000000000, is_stale: true },
      indiaVix: { value: 14, source_type: 'DELAYED_PUBLIC', as_of_timestamp: 1700000000000, is_stale: false },
      futuresBuildup: { value: 'UNAVAILABLE', source_type: 'DELAYED_PUBLIC', as_of_timestamp: 1700000000000, is_stale: true },
      largeDealsCount: 0
    },
    narrativeSummary: 'Replay snapshot',
    workerTimingsMs: {}
  });
  const loaded = store.getNiftySnapshots(10);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].snapshotId, 'REPLAY_1');

  // Walk-forward backtest with 40 synthetic historical bars
  const bars = Array.from({ length: 40 }, (_, i) => ({
    timestamp: 1700000000000 + i * 900_000,
    open: 24000 + i * 15,
    high: 24020 + i * 15,
    low: 23980 + i * 15,
    close: 24010 + i * 15 + (i % 5 === 0 ? -40 : 20),
    breadthScore: i % 5 === 0 ? 35 : 68,
    advancePct: i % 5 === 0 ? 34 : 70,
    top3ConcentrationPct: i % 5 === 0 ? 72 : 35,
    sectorAligned: i % 5 !== 0,
    divergences: i % 5 === 0 ? ['F', 'A'] : [],
    regime: i % 5 === 0 ? 'Moderate Bearish Breadth' : 'Moderate Bullish Breadth'
  }));
  const bt = runNiftyIntelligenceResearchBacktest({ bars });
  assert.equal(bt.available, true);
  assert.equal(bt.barsEvaluated, 40);
  assert.ok(bt.roundTripCostPct > 0);
  assert.ok(bt.outOfSampleBars >= 10);
});
