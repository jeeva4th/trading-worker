const test = require('node:test');
const assert = require('node:assert/strict');

const {
  planRetestEntry,
  createPendingLimitOrder,
  evaluatePendingOrder,
  revalidateAtFill,
  entryModeForGrade
} = require('../dist/engine/retestEntry');
const {
  MfeMaeTracker,
  aggregateAutopsy,
  timeStopDecision,
  validateExitRules,
  validateNoAverageLoser,
  validateStopChange
} = require('../dist/engine/exitAutopsy');

// Long: price 105 above FVG [100,102], ATR 2 -> limit 102 (zone high),
// invalidation 100 - 0.25*2 = 99.5 = default SL, risk 2.5, TP 112 -> RR 4,
// chase cap 102 + 2*2 = 106.
function longPlan(overrides = {}) {
  const res = planRetestEntry({
    direction: 'LONG', currentPrice: 105,
    zone: { low: 100, high: 102, kind: 'FVG' },
    atr: 2, takeProfit: 112, placedBarIndex: 10, grade: 'A',
    ...overrides
  });
  assert.ok(res.plan, res.reason);
  return res.plan;
}
// Short mirror: price 95 below OB [98,100], limit 98, invalidation 100.5,
// risk 2.5, TP 88 -> RR 4, chase cap 94.
function shortPlan(overrides = {}) {
  const res = planRetestEntry({
    direction: 'SHORT', currentPrice: 95,
    zone: { low: 98, high: 100, kind: 'OB' },
    atr: 2, takeProfit: 88, placedBarIndex: 10, grade: 'A',
    ...overrides
  });
  assert.ok(res.plan, res.reason);
  return res.plan;
}
const bar = (index, open, high, low, close) => ({ index, open, high, low, close });

test('plan long: limit at zone high, invalidation beyond far edge + ATR buffer', () => {
  const plan = longPlan();
  assert.equal(plan.limitPrice, 102);
  assert.equal(plan.invalidation, 99.5);
  assert.equal(plan.stopLoss, 99.5);
  assert.equal(plan.zone.midpoint, 101);
  assert.equal(plan.chaseCapPrice, 106);
  assert.equal(plan.expiryBars, 6);
  assert.equal(plan.riskRewardRatio, 4);
});

test('plan short: mirrored limit/invalidation/chase cap', () => {
  const plan = shortPlan();
  assert.equal(plan.limitPrice, 98);
  assert.equal(plan.invalidation, 100.5);
  assert.equal(plan.stopLoss, 100.5);
  assert.equal(plan.chaseCapPrice, 94);
  assert.equal(plan.riskRewardRatio, 4);
});

test('plan: midpoint limit, explicit SL/TP, configurable expiry', () => {
  const plan = longPlan({ limitAt: 'MIDPOINT', stopLoss: 98.5, takeProfit: 108.5, expiryBars: 3 });
  assert.equal(plan.limitPrice, 101);
  assert.equal(plan.stopLoss, 98.5);
  assert.equal(plan.expiryBars, 3);
  assert.ok(plan.riskRewardRatio >= 2);
});

test('plan: RR below 2 at limit price is rejected, cannot be configured lower', () => {
  const bad = planRetestEntry({
    direction: 'LONG', currentPrice: 105, zone: { low: 100, high: 102, kind: 'FVG' },
    atr: 2, takeProfit: 106, placedBarIndex: 10 // reward 4 / risk 2.5 = 1.6R
  });
  assert.equal(bad.plan, null);
  assert.match(bad.reason, /below minimum/);
  const lowered = planRetestEntry({
    direction: 'LONG', currentPrice: 105, zone: { low: 100, high: 102, kind: 'FVG' },
    atr: 2, takeProfit: 106, placedBarIndex: 10, minRiskRewardRatio: 1.0
  });
  assert.equal(lowered.plan, null);
});

test('plan: cost gate rejects fee trap; sane cost passes with costToRisk', () => {
  const trap = planRetestEntry({
    direction: 'LONG', currentPrice: 105, zone: { low: 100, high: 102, kind: 'FVG' },
    atr: 2, takeProfit: 112, placedBarIndex: 10, costRate: 0.01 // 1% vs 2.45% stop = 41% of 1R
  });
  assert.equal(trap.plan, null);
  assert.match(trap.reason, /Fee\/slippage trap/);
  const ok = longPlan({ costRate: 0.0013 });
  assert.ok(ok.costToRisk > 0 && ok.costToRisk <= 0.15);
});

test('plan: price beyond chase cap (extension) returns null with reason', () => {
  const res = planRetestEntry({
    direction: 'LONG', currentPrice: 107, zone: { low: 100, high: 102, kind: 'FVG' },
    atr: 2, takeProfit: 112, placedBarIndex: 10
  });
  assert.equal(res.plan, null);
  assert.match(res.reason, /chase cap/);
  const shortRes = planRetestEntry({
    direction: 'SHORT', currentPrice: 93, zone: { low: 98, high: 100, kind: 'OB' },
    atr: 2, takeProfit: 88, placedBarIndex: 10
  });
  assert.equal(shortRes.plan, null);
});

test('plan: missing/invalid inputs never produce a plan', () => {
  const base = {
    direction: 'LONG', currentPrice: 105, zone: { low: 100, high: 102, kind: 'FVG' },
    atr: 2, takeProfit: 112, placedBarIndex: 10
  };
  assert.equal(planRetestEntry({ ...base, takeProfit: undefined }).plan, null);
  assert.equal(planRetestEntry({ ...base, placedBarIndex: undefined }).plan, null);
  assert.equal(planRetestEntry({ ...base, zone: { low: 102, high: 100 } }).plan, null);
  assert.equal(planRetestEntry({ ...base, currentPrice: 99 }).plan, null); // through zone
  assert.equal(planRetestEntry({ ...base, currentPrice: NaN }).plan, null);
});

test('fill: later bar trading into zone fills at exactly the limit price', () => {
  const order = createPendingLimitOrder(longPlan());
  const ev = evaluatePendingOrder(order, bar(11, 103, 103.5, 101.8, 102.5));
  assert.equal(ev.status, 'FILLED');
  assert.equal(ev.fillPrice, 102);
  assert.equal(ev.order.status, 'FILLED');
  assert.equal(order.status, 'PENDING'); // input state never mutated
  const shortEv = evaluatePendingOrder(createPendingLimitOrder(shortPlan()),
    bar(11, 97, 98.4, 96.5, 97.5));
  assert.equal(shortEv.status, 'FILLED');
  assert.equal(shortEv.fillPrice, 98);
});

test('no lookahead: same bar (or earlier) can never fill', () => {
  const order = createPendingLimitOrder(longPlan()); // placed at bar 10
  const same = evaluatePendingOrder(order, bar(10, 103, 103.5, 100.5, 102.5));
  assert.equal(same.status, 'PENDING');
  assert.equal(same.fillPrice, undefined);
  assert.match(same.reason, /No-lookahead/);
  const earlier = evaluatePendingOrder(order, bar(9, 103, 103.5, 100.5, 102.5));
  assert.equal(earlier.status, 'PENDING');
});

test('no fill while price stays away; chase-cancel on close beyond cap', () => {
  let order = createPendingLimitOrder(longPlan());
  let ev = evaluatePendingOrder(order, bar(11, 104, 105, 103, 104.5));
  assert.equal(ev.status, 'PENDING');
  order = ev.order;
  ev = evaluatePendingOrder(order, bar(12, 105, 107, 104, 106.5)); // close > cap 106
  assert.equal(ev.status, 'CHASE_CANCELLED');
  // Wick beyond cap closing back does not cancel.
  const wick = evaluatePendingOrder(createPendingLimitOrder(longPlan()),
    bar(11, 104, 107, 103, 104.5));
  assert.equal(wick.status, 'PENDING');
  // Short mirror.
  const shortEv = evaluatePendingOrder(createPendingLimitOrder(shortPlan()),
    bar(11, 95, 96, 93, 93.5)); // close < cap 94
  assert.equal(shortEv.status, 'CHASE_CANCELLED');
});

test('expiry: unfilled after expiryBars; fill on final live bar counts', () => {
  let order = createPendingLimitOrder(longPlan()); // live bars 11..16
  let ev;
  for (let i = 11; i <= 16; i++) {
    ev = evaluatePendingOrder(order, bar(i, 103.5, 104, 102.5, 103.5));
    order = ev.order;
  }
  assert.equal(ev.status, 'EXPIRED');
  const lastBarFill = evaluatePendingOrder(createPendingLimitOrder(longPlan()),
    bar(16, 103, 103.5, 101.9, 102.5));
  assert.equal(lastBarFill.status, 'FILLED');
  // A bar arriving after the window never backfills.
  const late = evaluatePendingOrder(createPendingLimitOrder(longPlan()),
    bar(17, 103, 103.5, 101.9, 102.5));
  assert.equal(late.status, 'EXPIRED');
  assert.equal(late.fillPrice, undefined);
});

test('invalidation before fill: gap open beyond invalidation', () => {
  const ev = evaluatePendingOrder(createPendingLimitOrder(longPlan()),
    bar(11, 99, 99.5, 98.5, 99)); // opens below invalidation 99.5
  assert.equal(ev.status, 'INVALIDATED');
  assert.equal(ev.fillPrice, undefined);
  const shortEv = evaluatePendingOrder(createPendingLimitOrder(shortPlan()),
    bar(11, 101, 101.5, 100.6, 101));
  assert.equal(shortEv.status, 'INVALIDATED');
});

test('intra-bar ordering: fill first unless bar opens beyond invalidation', () => {
  // Opens above invalidation, trades through limit, closes beyond
  // invalidation: the limit fill happened first, stop manages it after.
  const ev = evaluatePendingOrder(createPendingLimitOrder(longPlan()),
    bar(11, 103, 103.5, 99, 99.2));
  assert.equal(ev.status, 'FILLED');
  assert.equal(ev.fillPrice, 102);
});

test('terminal orders do not transition again; invalid bar stays pending', () => {
  const filled = evaluatePendingOrder(createPendingLimitOrder(longPlan()),
    bar(11, 103, 103.5, 101.8, 102.5));
  const again = evaluatePendingOrder(filled.order, bar(12, 90, 91, 89, 90));
  assert.equal(again.status, 'FILLED');
  assert.equal(again.fillPrice, 102);
  const badBar = evaluatePendingOrder(createPendingLimitOrder(longPlan()),
    bar(11, NaN, NaN, NaN, NaN));
  assert.equal(badBar.status, 'PENDING');
});

test('revalidateAtFill: broken RR / cost / chase fill rejected, planned fill passes', () => {
  const plan = longPlan();
  assert.equal(revalidateAtFill(plan, 102, 0.0013).valid, true);
  const chased = revalidateAtFill(plan, 108, 0.0013); // beyond cap, RR < 2
  assert.equal(chased.valid, false);
  assert.ok(chased.reasons.length >= 1);
  const feeTrap = revalidateAtFill(plan, 102, 0.01);
  assert.equal(feeTrap.valid, false);
  assert.ok(feeTrap.reasons.some(r => r.includes('Fee/slippage trap')));
  const throughZone = revalidateAtFill(plan, 99, 0.0013);
  assert.equal(throughZone.valid, false);
});

test('entryModeForGrade: A+ market fallback, A retest-required, B/C shadow', () => {
  assert.equal(entryModeForGrade('A+', false).mode, 'MARKET_ALLOWED');
  assert.equal(entryModeForGrade('A+', false).canTrade, true);
  assert.equal(entryModeForGrade('A+', true).mode, 'RETEST_LIMIT');
  assert.equal(entryModeForGrade('A', true).mode, 'RETEST_LIMIT');
  const aNoZone = entryModeForGrade('A', false);
  assert.equal(aNoZone.mode, 'RETEST_REQUIRED');
  assert.equal(aNoZone.canTrade, false);
  for (const g of ['B', 'C']) {
    const d = entryModeForGrade(g, true);
    assert.equal(d.mode, 'SHADOW_ONLY');
    assert.equal(d.canTrade, false);
    assert.equal(d.shadowOnly, true);
  }
  assert.equal(entryModeForGrade(undefined, true).mode, 'NO_TRADE');
  assert.equal(entryModeForGrade('Z', true).canTrade, false);
});

// --- Exit autopsy -----------------------------------------------------------

test('MFE/MAE long math in R, clamped, capture ratio', () => {
  const t = MfeMaeTracker.init(100, 'LONG', 98); // risk 2
  assert.equal(t.riskDistance, 2);
  t.update(103, 99.5); // MFE 1.5R, MAE 0.25R
  let snap = t.snapshot();
  assert.equal(snap.mfeR, 1.5);
  assert.equal(snap.maeR, 0.25);
  assert.equal(snap.captureRatio, null); // realized unknown
  t.update(102, 97); // MAE now 1.5R, MFE unchanged
  snap = t.snapshot(1.2);
  assert.equal(snap.mfeR, 1.5);
  assert.equal(snap.maeR, 1.5);
  assert.ok(Math.abs(snap.captureRatio - 0.8) < 1e-9);
  // Excursions never go negative / shrink; invalid bars ignored.
  t.update(99, 100.5);
  t.update(NaN, NaN);
  snap = t.snapshot();
  assert.equal(snap.mfeR, 1.5);
  assert.equal(snap.maeR, 1.5);
});

test('MFE/MAE short math mirrored; invalid construction throws', () => {
  const t = new MfeMaeTracker(100, 'SHORT', 102); // risk 2
  t.update(100.5, 96); // MFE (100-96)/2 = 2R, MAE 0.25R
  const snap = t.snapshot(1.5);
  assert.equal(snap.mfeR, 2);
  assert.equal(snap.maeR, 0.25);
  assert.equal(snap.captureRatio, 0.75);
  assert.throws(() => new MfeMaeTracker(100, 'LONG', 100), RangeError);
  assert.throws(() => new MfeMaeTracker(100, 'LONG', 102), RangeError);
  assert.throws(() => new MfeMaeTracker(100, 'SHORT', 98), RangeError);
});

test('aggregateAutopsy: winners/losers MFE, MAE, capture; empty explicit', () => {
  const agg = aggregateAutopsy([
    { realizedR: 2, mfeR: 2.5, maeR: 0.5, won: true },
    { realizedR: 1, mfeR: 2, maeR: 0.2, won: true },
    { realizedR: -1, mfeR: 0.4, maeR: 1, won: false },
    { realizedR: -1, mfeR: 0.6, maeR: 1.1, won: false }
  ]);
  assert.equal(agg.count, 4);
  assert.equal(agg.wins, 2);
  assert.equal(agg.losses, 2);
  assert.equal(agg.winRate, 0.5);
  assert.equal(agg.avgMfeRWinners, 2.25);
  assert.equal(agg.avgMfeRLosers, 0.5);
  assert.ok(Math.abs(agg.avgMaeR - 0.7) < 1e-9);
  assert.ok(Math.abs(agg.avgCaptureRatioWinners - 0.65) < 1e-9); // (0.8+0.5)/2
  assert.ok(agg.avgCaptureRatio < agg.avgCaptureRatioWinners); // losers drag it
  const empty = aggregateAutopsy([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.winRate, null);
  assert.equal(empty.avgMfeRWinners, null);
  assert.equal(empty.avgCaptureRatio, null);
  // Missing realizedR is skipped, never zero; missing mfeR excluded from avg.
  const partial = aggregateAutopsy([
    { realizedR: 2, maeR: 0.5 }, { realizedR: NaN, mfeR: 9 }
  ]);
  assert.equal(partial.count, 1);
  assert.equal(partial.skipped, 1);
  assert.equal(partial.avgMfeRWinners, null);
});

test('timeStopDecision: fires only when time up and bestR below threshold', () => {
  assert.equal(timeStopDecision({ barsHeld: 12, maxBars: 12, bestR: 0.3 }).exit, true);
  assert.equal(timeStopDecision({ barsHeld: 20, maxBars: 12, bestR: 0.49 }).exit, true);
  assert.equal(timeStopDecision({ barsHeld: 12, maxBars: 12, bestR: 0.5 }).exit, false);
  assert.equal(timeStopDecision({ barsHeld: 99, maxBars: 12, bestR: 1.8 }).exit, false);
  assert.equal(timeStopDecision({ barsHeld: 11, maxBars: 12, bestR: 0.1 }).exit, false);
  assert.equal(timeStopDecision({ barsHeld: 12, maxBars: 12 }).exit, false); // unknown bestR
  // Configurable threshold + mfeR alias.
  assert.equal(timeStopDecision({ barsHeld: 8, maxBars: 8, mfeR: 0.7, thresholdR: 1.0 }).exit, true);
  assert.equal(timeStopDecision({ barsHeld: 8, maxBars: 8, mfeR: 0.7, thresholdR: 0.5 }).exit, false);
});

test('validateExitRules: early partial/BE/trailing flagged, compliant passes', () => {
  const bad = validateExitRules({ partialTpR: 1.2, breakEvenR: 0.8, trailingStartR: 1.5 });
  assert.equal(bad.valid, false);
  assert.equal(bad.violations.length, 3);
  const good = validateExitRules({ partialTpR: 1.4, breakEvenR: 1.0, trailingStartR: 2.0 });
  assert.equal(good.valid, true);
  assert.equal(good.violations.length, 0);
  const unconfigured = validateExitRules({});
  assert.equal(unconfigured.valid, true);
  assert.equal(unconfigured.warnings.length, 3);
  assert.equal(validateExitRules({ partialTpR: NaN }).valid, false);
});

test('validateNoAverageLoser: loser blocked, winner/strict/other-symbol rules', () => {
  const losing = { symbol: 'BTC/USDT', direction: 'LONG', entryPrice: 100, currentPrice: 98 };
  const cand = { symbol: 'BTC/USDT', direction: 'LONG' };
  assert.equal(validateNoAverageLoser(losing, cand).allowed, false);
  assert.equal(validateNoAverageLoser(
    { symbol: 'BTC/USDT', side: 'LONG', unrealizedR: -0.4 }, cand).allowed, false);
  const winning = { symbol: 'BTC/USDT', direction: 'LONG', entryPrice: 100, currentPrice: 103 };
  assert.equal(validateNoAverageLoser(winning, cand).allowed, true);
  assert.equal(validateNoAverageLoser(winning, cand, { strict: true }).allowed, false);
  assert.equal(validateNoAverageLoser(losing,
    { symbol: 'ETH/USDT', direction: 'LONG' }).allowed, true);
  assert.equal(validateNoAverageLoser(losing,
    { symbol: 'BTC/USDT', direction: 'SHORT' }).allowed, true);
  assert.equal(validateNoAverageLoser(null, cand).allowed, true);
  // Unverifiable P&L blocks the add.
  assert.equal(validateNoAverageLoser(
    { symbol: 'BTC/USDT', direction: 'LONG', entryPrice: 100 }, cand).allowed, false);
  // Short loser: price above entry.
  assert.equal(validateNoAverageLoser(
    { symbol: 'BTC/USDT', direction: 'SHORT', entryPrice: 100, currentPrice: 102 },
    { symbol: 'btc/usdt', direction: 'SELL' }).allowed, false);
});

test('validateStopChange: tightening allowed, widening blocked, equal ok', () => {
  assert.equal(validateStopChange(98, 99, 'LONG').allowed, true);
  assert.equal(validateStopChange(98, 99, 'LONG').tightening, true);
  assert.equal(validateStopChange(98, 101, 'LONG').allowed, true); // through entry
  assert.equal(validateStopChange(98, 97, 'LONG').allowed, false);
  assert.equal(validateStopChange(98, 98, 'LONG').allowed, true);
  assert.equal(validateStopChange(102, 101, 'SHORT').allowed, true);
  assert.equal(validateStopChange(102, 103, 'SHORT').allowed, false);
  assert.equal(validateStopChange(102, 102, 'SHORT').allowed, true);
  assert.equal(validateStopChange(NaN, 99, 'LONG').allowed, false);
  assert.equal(validateStopChange(98, 99, 'SIDEWAYS').allowed, false);
});
