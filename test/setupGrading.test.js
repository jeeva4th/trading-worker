'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_GRADE_CONFIG,
  gradeSetup,
  gradeForPassedCount,
  gradeSizeMultiplier,
  evaluateLocation,
  evaluateHtfBias,
  evaluateTrigger,
  evaluateOrderFlow,
  evaluateSessionVolatility,
  evaluateRrCost,
  volatilitySizeMultiplier,
  combinedSizeMultiplier,
  evaluateRelativeStrength,
  relativeStrengthRank,
  correlationCluster,
  correlatedConflict
} = require('../dist/engine/setupGrading');

// 2026-12-03 is a Thursday (regular trading day).
const THU = '2026-12-03';
const utc = (hh, mm = 0, day = THU) => Date.parse(`${day}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`);
const ist = (hh, mm = 0, day = THU) =>
  Date.parse(`${day}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`);

/** A complete 6/6 long BTC setup at 14:00 UTC (London/NY overlap). */
function aplusInput() {
  return {
    direction: 'LONG',
    symbol: 'BTC/USDT',
    canonicalId: 'BTC-USDT-PERP',
    now: utc(14),
    location: { distanceToZoneAtr: 0.3, zoneType: 'FVG', extensionAtr: 0.8 },
    htfBias: { htfBias: 'BULLISH', regime: 'TRENDING_BULL', mtfAligned: true },
    trigger: { sweep: true, displacement: true, bos: true },
    orderFlow: {
      ageMs: 1000,
      cvdDirection: 'BULLISH',
      absorptionDirection: 'BULLISH',
      bigTradeDirection: 'BULLISH',
      oiChangePct: 2,
      priceChangePct: 1,
      fundingRatePct: 0.01
    },
    sessionVolatility: {
      instrument: { marketType: 'binance_futures', timezone: 'UTC' },
      atrPercentile: 50,
      extensionAtr: 0.8,
      highImpactEventInMinutes: 120
    },
    rrCost: { entry: 100, stopLoss: 98, takeProfit: 105, roundTripCostFrac: 0.0013 },
    atrPercentile: 50
  };
}

const pillarOf = (result, name) => result.pillars.find(p => p.name === name);

/* ---------------- grade ladder ---------------- */

test('6/6 = A+, canOpen, size 1.0 at mid volatility', () => {
  const r = gradeSetup(aplusInput());
  assert.equal(r.grade, 'A+');
  assert.equal(r.passed, 6);
  assert.equal(r.total, 6);
  assert.equal(r.canOpen, true);
  assert.equal(r.shadowOnly, false);
  assert.equal(r.sizeMultiplier, 1);
  assert.ok(r.pillars.every(p => p.pass));
  assert.deepEqual(
    r.pillars.map(p => p.name),
    ['location', 'htfBias', 'trigger', 'orderFlow', 'sessionVolatility', 'rrCost']
  );
});

test('5/6 with order flow missing = A, canOpen, size 0.5 (missing flow caps at A)', () => {
  const input = aplusInput();
  delete input.orderFlow;
  const r = gradeSetup(input);
  assert.equal(r.grade, 'A');
  assert.equal(r.passed, 5);
  assert.equal(r.canOpen, true);
  assert.equal(r.shadowOnly, false);
  assert.equal(r.sizeMultiplier, 0.5);
  const of = pillarOf(r, 'orderFlow');
  assert.equal(of.pass, false);
  assert.ok(of.reasons.some(x => x.includes('missing')));
});

test('4/6 = B, shadowOnly, size 0, cannot open', () => {
  const input = aplusInput();
  delete input.orderFlow;
  input.trigger = { sweep: true, displacement: false };
  const r = gradeSetup(input);
  assert.equal(r.grade, 'B');
  assert.equal(r.passed, 4);
  assert.equal(r.canOpen, false);
  assert.equal(r.shadowOnly, true);
  assert.equal(r.sizeMultiplier, 0);
});

test('<=3/6 = C, shadowOnly, size 0; empty evidence passes nothing', () => {
  const input = aplusInput();
  delete input.orderFlow;
  delete input.trigger;
  delete input.location;
  const r = gradeSetup(input);
  assert.equal(r.grade, 'C');
  assert.equal(r.passed, 3);
  assert.equal(r.canOpen, false);
  assert.equal(r.sizeMultiplier, 0);

  const empty = gradeSetup({ direction: 'LONG' });
  assert.equal(empty.passed, 0);
  assert.equal(empty.grade, 'C');
  assert.equal(empty.canOpen, false);
  for (const p of empty.pillars) {
    assert.equal(p.pass, false, p.name);
    assert.ok(p.reasons.length > 0, `${p.name} must explain the failure`);
  }
});

test('grade ladder and caps are exact', () => {
  assert.equal(gradeForPassedCount(6), 'A+');
  assert.equal(gradeForPassedCount(5), 'A');
  assert.equal(gradeForPassedCount(4), 'B');
  assert.equal(gradeForPassedCount(3), 'C');
  assert.equal(gradeForPassedCount(0), 'C');
  assert.equal(gradeSizeMultiplier('A+'), 1);
  assert.equal(gradeSizeMultiplier('A'), 0.5);
  assert.equal(gradeSizeMultiplier('B'), 0);
  assert.equal(gradeSizeMultiplier('C'), 0);
  assert.equal(DEFAULT_GRADE_CONFIG.gradeMode, 'a-and-aplus');
});

test('volatility scaling applies inside gradeSetup and never exceeds the cap', () => {
  const hot = aplusInput();
  hot.atrPercentile = 90;
  hot.sessionVolatility.atrPercentile = 90;
  const r = gradeSetup(hot);
  assert.equal(r.grade, 'A+');
  assert.ok(r.volatilityMultiplier < 1 && r.volatilityMultiplier >= 0.5);
  assert.equal(r.sizeMultiplier, r.volatilityMultiplier);
  assert.ok(r.sizeMultiplier <= 1);

  // ATR percentile 5 fails the session pillar (dead) -> A, and vol floor halves again.
  const dead = aplusInput();
  dead.atrPercentile = 5;
  dead.sessionVolatility.atrPercentile = 5;
  const rd = gradeSetup(dead);
  assert.equal(rd.grade, 'A');
  assert.equal(rd.sizeMultiplier, 0.25);
});

/* ---------------- grade modes ---------------- */

test("gradeMode 'aplus-only': A cannot open, A+ can", () => {
  const a = aplusInput();
  delete a.orderFlow;
  const ra = gradeSetup(a, { gradeMode: 'aplus-only' });
  assert.equal(ra.grade, 'A');
  assert.equal(ra.canOpen, false);
  assert.equal(ra.shadowOnly, true);

  const raplus = gradeSetup(aplusInput(), { gradeMode: 'aplus-only' });
  assert.equal(raplus.canOpen, true);
});

test("gradeMode 'off': advisory only — canOpen true but size still follows grade", () => {
  const b = aplusInput();
  delete b.orderFlow;
  b.trigger = { sweep: true, displacement: false };
  const r = gradeSetup(b, { gradeMode: 'off' });
  assert.equal(r.grade, 'B');
  assert.equal(r.canOpen, true);
  assert.equal(r.shadowOnly, false);
  assert.equal(r.sizeMultiplier, 0); // guard: B/C never size, even when off
  assert.ok(r.reasons.some(x => x.includes('advisory')));

  // Mode can also arrive via input.config.
  const viaInput = gradeSetup({ ...aplusInput(), config: { gradeMode: 'off' } });
  assert.equal(viaInput.gradeMode, 'off');
  assert.equal(viaInput.canOpen, true);
  assert.equal(viaInput.sizeMultiplier, 1);
});

/* ---------------- location ---------------- */

test('location: inside zone / near zone pass; far, chasing, missing fail', () => {
  assert.equal(evaluateLocation({ insideZone: true, zoneType: 'ORDER_BLOCK' }).pass, true);
  assert.equal(evaluateLocation({ distanceToZoneAtr: 0.5 }).pass, true);
  assert.equal(evaluateLocation({ distanceToZoneAtr: 0.9 }).pass, false);
  // Chasing fails even inside a zone.
  const chase = evaluateLocation({ insideZone: true, extensionAtr: 2.2 });
  assert.equal(chase.pass, false);
  assert.ok(chase.reasons.some(x => x.includes('chasing')));
  assert.equal(evaluateLocation({ distanceToZoneAtr: 0.2, extensionAtr: 1.81 }).pass, false);
  assert.equal(evaluateLocation({}).pass, false);
  assert.equal(evaluateLocation(null).pass, false);
  assert.equal(evaluateLocation({ insideZone: false }).pass, false);
  // Configurable threshold.
  assert.equal(evaluateLocation({ distanceToZoneAtr: 0.9 }, { locationMaxDistanceAtr: 1.0 }).pass, true);
});

/* ---------------- HTF bias ---------------- */

test('htfBias: aligned passes; neutral, opposite, missing fail', () => {
  assert.equal(evaluateHtfBias('LONG', { htfBias: 'BULLISH' }).pass, true);
  assert.equal(evaluateHtfBias('SELL', { htfBias: 'BEARISH' }).pass, true);
  assert.equal(evaluateHtfBias('LONG', { htfBias: 'NEUTRAL' }).pass, false);
  assert.equal(evaluateHtfBias('LONG', { htfBias: 'BEARISH' }).pass, false);
  assert.equal(evaluateHtfBias('LONG', {}).pass, false);
  assert.equal(evaluateHtfBias('LONG', null).pass, false);
  // Regime alone is not HTF confirmation; regime + MTF flag is.
  assert.equal(evaluateHtfBias('LONG', { regime: 'TRENDING_BULL' }).pass, false);
  assert.equal(evaluateHtfBias('LONG', { regime: 'TRENDING_BULL', mtfAligned: true }).pass, true);
  // Conflicting regime / explicit MTF false veto an aligned bias.
  assert.equal(evaluateHtfBias('LONG', { htfBias: 'BULLISH', regime: 'TRENDING_BEAR' }).pass, false);
  assert.equal(evaluateHtfBias('LONG', { htfBias: 'BULLISH', mtfAligned: false }).pass, false);
});

/* ---------------- trigger ---------------- */

test('trigger: sweep alone fails; sweep+displacement, BOS, CHoCH, engulfing pass', () => {
  const sweepAlone = evaluateTrigger('LONG', { sweep: true, displacement: false });
  assert.equal(sweepAlone.pass, false);
  assert.ok(sweepAlone.reasons.some(x => x.includes('without displacement')));
  assert.equal(evaluateTrigger('LONG', { sweep: true, displacement: true }).pass, true);
  assert.equal(evaluateTrigger('LONG', { bos: true }).pass, true);
  assert.equal(evaluateTrigger('SHORT', { choch: true }).pass, true);
  assert.equal(evaluateTrigger('LONG', { engulfing: true }).pass, true);
  assert.equal(evaluateTrigger('LONG', { displacement: true }).pass, false);
  assert.equal(evaluateTrigger('LONG', {}).pass, false);
  assert.equal(evaluateTrigger('LONG', null).pass, false);
  assert.equal(evaluateTrigger('LONG', { sweep: false, bos: false }).pass, false);
  // Diagnostics vocabulary: aligned structure event passes, opposite fails.
  assert.equal(evaluateTrigger('LONG', { structureEvent: 'BOS_BULL' }).pass, true);
  assert.equal(evaluateTrigger('LONG', { structureEvent: 'BOS_BEAR', bos: true }).pass, false);
  assert.equal(evaluateTrigger('SHORT', { sweepType: 'BEARISH_SWEEP', displacement: true }).pass, true);
  assert.equal(evaluateTrigger('LONG', { sweepType: 'BEARISH_SWEEP', displacement: true }).pass, false);
});

/* ---------------- order flow ---------------- */

test('orderFlow: fresh multi-signal confirmation passes', () => {
  const r = evaluateOrderFlow('LONG', aplusInput().orderFlow);
  assert.equal(r.pass, true);
  // Snapshot-shaped evidence: cvdUsd sign + whale counts + timestamp ageing.
  const snap = evaluateOrderFlow('SHORT', {
    timestampMs: utc(14) - 2000,
    nowMs: utc(14),
    cvdUsd: -250000,
    whaleBuyCount: 1,
    whaleSellCount: 4,
    fundingRatePct: -0.01
  });
  assert.equal(snap.pass, true);
});

test('orderFlow: missing, stale, unknown-age, and single-signal all fail', () => {
  assert.equal(evaluateOrderFlow('LONG', null).pass, false);
  assert.equal(evaluateOrderFlow('LONG', { available: false }).pass, false);

  const stale = evaluateOrderFlow('LONG', { ...aplusInput().orderFlow, ageMs: 60_000 });
  assert.equal(stale.pass, false);
  assert.ok(stale.reasons.some(x => x.includes('stale')));

  const noAge = evaluateOrderFlow('LONG', { cvdDirection: 'BULLISH', absorptionDirection: 'BULLISH' });
  assert.equal(noAge.pass, false);
  assert.ok(noAge.reasons.some(x => x.includes('freshness unknown')));

  const single = evaluateOrderFlow('LONG', { ageMs: 500, cvdDirection: 'BULLISH' });
  assert.equal(single.pass, false);
  assert.ok(single.reasons.some(x => x.includes('insufficient')));

  const conflicted = evaluateOrderFlow('LONG', {
    ageMs: 500,
    cvdDirection: 'BULLISH',
    absorptionDirection: 'BULLISH',
    bigTradeDirection: 'BEARISH',
    cvdDivergence: 'BEARISH'
  });
  assert.equal(conflicted.pass, false);
});

test('orderFlow: extreme funding against direction fails; benign funding earns no credit', () => {
  const crowdedLong = evaluateOrderFlow('LONG', { ...aplusInput().orderFlow, fundingRatePct: 0.08 });
  assert.equal(crowdedLong.pass, false);
  assert.ok(crowdedLong.reasons.some(x => x.includes('funding')));

  const crowdedShort = evaluateOrderFlow('SHORT', {
    ageMs: 500,
    cvdDirection: 'BEARISH',
    absorptionDirection: 'BEARISH',
    fundingRatePct: -0.08
  });
  assert.equal(crowdedShort.pass, false);

  // Funding alone (even favourable) is not confirmation.
  assert.equal(evaluateOrderFlow('LONG', { ageMs: 500, fundingRatePct: -0.04 }).pass, false);
});

test('orderFlow: OI rising with price confirms the price direction only', () => {
  const base = { ageMs: 500, cvdDirection: 'BULLISH' };
  // OI up + price up = new longs: second aligned signal -> pass.
  assert.equal(evaluateOrderFlow('LONG', { ...base, oiChangePct: 3, priceChangePct: 1.5 }).pass, true);
  // OI up + price down = new shorts: opposing, still only 1 aligned -> fail.
  assert.equal(evaluateOrderFlow('LONG', { ...base, oiChangePct: 3, priceChangePct: -1.5 }).pass, false);
  // OI falling confirms nothing.
  assert.equal(evaluateOrderFlow('LONG', { ...base, oiChangePct: -3, priceChangePct: 1.5 }).pass, false);
});

/* ---------------- session / volatility / news ---------------- */

const nseEvidence = (now, extra = {}) => ({
  instrument: { marketType: 'nse_index', timezone: 'Asia/Kolkata', canonicalId: 'NIFTY50-IDX' },
  now,
  atrPercentile: 50,
  extensionAtr: 0.8,
  highImpactEventInMinutes: 180,
  ...extra
});
const cryptoEvidence = (now, extra = {}) => ({
  instrument: { marketType: 'binance_futures', timezone: 'UTC', canonicalId: 'BTC-USDT-PERP' },
  now,
  atrPercentile: 50,
  extensionAtr: 0.8,
  highImpactEventInMinutes: 180,
  ...extra
});

test('session: NSE prime 09:30 IST passes, 14:00 IST fails (timezone-correct)', () => {
  assert.equal(evaluateSessionVolatility(nseEvidence(ist(9, 30))).pass, true);
  assert.equal(evaluateSessionVolatility(nseEvidence(ist(9, 15))).pass, true);
  assert.equal(evaluateSessionVolatility(nseEvidence(ist(14, 0))).pass, false);
  assert.equal(evaluateSessionVolatility(nseEvidence(ist(9, 14))).pass, false);
  // Same instant expressed in UTC must agree: 09:30 IST = 04:00 UTC.
  assert.equal(evaluateSessionVolatility(nseEvidence(utc(4, 0))).pass, true);
  // Weekend NSE prime time still fails (2026-12-05 is a Saturday).
  assert.equal(evaluateSessionVolatility(nseEvidence(ist(9, 30, '2026-12-05'))).pass, false);
});

test('session: crypto London and NY overlap pass, dead hours and weekends fail', () => {
  assert.equal(evaluateSessionVolatility(cryptoEvidence(utc(8, 0))).pass, true); // London
  assert.equal(evaluateSessionVolatility(cryptoEvidence(utc(14, 0))).pass, true); // overlap
  assert.equal(evaluateSessionVolatility(cryptoEvidence(utc(3, 0))).pass, false);
  assert.equal(evaluateSessionVolatility(cryptoEvidence(utc(11, 30))).pass, false); // lunch gap
  assert.equal(evaluateSessionVolatility(cryptoEvidence(utc(14, 0, '2026-12-05'))).pass, false); // Saturday
  // Gold perp uses the same global windows.
  const gold = cryptoEvidence(utc(14, 0));
  gold.instrument.canonicalId = 'XAU-USDT-PERP';
  assert.equal(evaluateSessionVolatility(gold).pass, true);
  // Missing time / instrument evidence fails closed.
  assert.equal(evaluateSessionVolatility({ atrPercentile: 50 }).pass, false);
  assert.equal(evaluateSessionVolatility(null).pass, false);
});

test('session: ATR percentile dead / exhausted / missing fail', () => {
  assert.equal(evaluateSessionVolatility(cryptoEvidence(utc(14), { atrPercentile: 5 })).pass, false);
  assert.equal(evaluateSessionVolatility(cryptoEvidence(utc(14), { atrPercentile: 10 })).pass, true);
  const exhausted = evaluateSessionVolatility(
    cryptoEvidence(utc(14), { atrPercentile: 97, extensionAtr: 2.0 })
  );
  assert.equal(exhausted.pass, false);
  assert.ok(exhausted.reasons.some(x => x.includes('exhausted')));
  // High percentile without extension is elevated, not exhausted.
  assert.equal(
    evaluateSessionVolatility(cryptoEvidence(utc(14), { atrPercentile: 97, extensionAtr: 0.5 })).pass,
    true
  );
  // High percentile with unknown extension cannot rule out exhaustion.
  const unknownExt = cryptoEvidence(utc(14), { atrPercentile: 97 });
  delete unknownExt.extensionAtr;
  assert.equal(evaluateSessionVolatility(unknownExt).pass, false);
  const missingAtr = cryptoEvidence(utc(14));
  delete missingAtr.atrPercentile;
  assert.equal(evaluateSessionVolatility(missingAtr).pass, false);
});

test('session: news blackout fails; unavailable calendar is stated, not faked', () => {
  const before = evaluateSessionVolatility(cryptoEvidence(utc(14), { highImpactEventInMinutes: 20 }));
  assert.equal(before.pass, false);
  assert.ok(before.reasons.some(x => x.includes('blackout')));

  const after = evaluateSessionVolatility(cryptoEvidence(utc(14), { highImpactEventInMinutes: -10 }));
  assert.equal(after.pass, false);

  assert.equal(
    evaluateSessionVolatility(cryptoEvidence(utc(14), { highImpactEventInMinutes: 45 })).pass,
    true
  );
  assert.equal(
    evaluateSessionVolatility(cryptoEvidence(utc(14), { highImpactEventInMinutes: -20 })).pass,
    true
  );

  const noCalendar = evaluateSessionVolatility(
    cryptoEvidence(utc(14), { highImpactEventInMinutes: null })
  );
  assert.equal(noCalendar.pass, true); // decided on session + vol alone
  assert.ok(noCalendar.reasons.some(x => x === 'news calendar unavailable'));

  // Unavailable calendar does not rescue a bad session.
  const badSessionNoCal = evaluateSessionVolatility(
    cryptoEvidence(utc(3), { highImpactEventInMinutes: null })
  );
  assert.equal(badSessionNoCal.pass, false);
  assert.ok(badSessionNoCal.reasons.some(x => x === 'news calendar unavailable'));
});

/* ---------------- RR / cost ---------------- */

test('rrCost: good levels pass with net RR reported', () => {
  const r = evaluateRrCost('LONG', { entry: 100, stopLoss: 98, takeProfit: 105, roundTripCostFrac: 0.0013 });
  assert.equal(r.pass, true);
  assert.ok(r.reasons.some(x => x.includes('net RR 1:2.44'))); // 2.50 gross - 0.065R cost
  assert.equal(
    evaluateRrCost('SHORT', { entry: 100, stopLoss: 102, takeProfit: 95, costRate: 0.0013 }).pass,
    true
  );
  // Precomputed form.
  assert.equal(evaluateRrCost('LONG', { grossRR: 2.5, costToRisk: 0.06 }).pass, true);
});

test('rrCost: sub-2 RR, fee trap, missing levels/cost, wrong-side levels fail', () => {
  assert.equal(
    evaluateRrCost('LONG', { entry: 100, stopLoss: 98, takeProfit: 103, roundTripCostFrac: 0.0013 }).pass,
    false
  ); // 1.5R
  const trap = evaluateRrCost('LONG', {
    entry: 100, stopLoss: 99.8, takeProfit: 100.4, roundTripCostFrac: 0.0013
  }); // 2R gross but cost = 65% of stop
  assert.equal(trap.pass, false);
  assert.ok(trap.reasons.some(x => x.includes('fee/slippage trap')));

  assert.equal(evaluateRrCost('LONG', {}).pass, false);
  assert.equal(evaluateRrCost('LONG', null).pass, false);
  assert.equal(evaluateRrCost('LONG', { entry: 100, stopLoss: 98 }).pass, false);
  // Unknown cost is not zero cost.
  const noCost = evaluateRrCost('LONG', { entry: 100, stopLoss: 98, takeProfit: 105 });
  assert.equal(noCost.pass, false);
  assert.ok(noCost.reasons.some(x => x.includes('cost evidence missing')));
  assert.equal(evaluateRrCost('LONG', { grossRR: 3 }).pass, false);
  // Wrong-side SL/TP.
  assert.equal(
    evaluateRrCost('LONG', { entry: 100, stopLoss: 102, takeProfit: 105, roundTripCostFrac: 0.001 }).pass,
    false
  );
  assert.equal(
    evaluateRrCost('SHORT', { entry: 100, stopLoss: 98, takeProfit: 95, roundTripCostFrac: 0.001 }).pass,
    false
  );
});

/* ---------------- volatility sizing ---------------- */

test('volatilitySizeMultiplier: clamped 0.5-1.0, mid = 1, extremes/missing = 0.5', () => {
  assert.equal(volatilitySizeMultiplier(50), 1);
  assert.equal(volatilitySizeMultiplier(30), 1);
  assert.equal(volatilitySizeMultiplier(70), 1);
  assert.equal(volatilitySizeMultiplier(5), 0.5);
  assert.equal(volatilitySizeMultiplier(99), 0.5);
  assert.equal(volatilitySizeMultiplier(undefined), 0.5);
  assert.equal(volatilitySizeMultiplier(null), 0.5);
  assert.equal(volatilitySizeMultiplier(NaN), 0.5);
  assert.equal(volatilitySizeMultiplier(20), 0.75);
  assert.equal(volatilitySizeMultiplier(82.5), 0.75);
  for (let p = 0; p <= 100; p += 2.5) {
    const m = volatilitySizeMultiplier(p);
    assert.ok(m >= 0.5 && m <= 1, `p=${p} m=${m}`);
  }
});

test('combinedSizeMultiplier: never exceeds grade cap; B/C always 0', () => {
  assert.equal(combinedSizeMultiplier('A+', 50), 1);
  assert.equal(combinedSizeMultiplier('A+', 5), 0.5);
  assert.equal(combinedSizeMultiplier('A', 50), 0.5);
  assert.equal(combinedSizeMultiplier('A', 5), 0.25);
  assert.equal(combinedSizeMultiplier('B', 50), 0);
  assert.equal(combinedSizeMultiplier('C', 50), 0);
  for (const grade of ['A+', 'A', 'B', 'C']) {
    for (let p = 0; p <= 100; p += 5) {
      assert.ok(combinedSizeMultiplier(grade, p) <= gradeSizeMultiplier(grade));
    }
  }
});

/* ---------------- relative strength ---------------- */

test('relative strength: longs must not lag, shorts must not fight strength', () => {
  assert.equal(evaluateRelativeStrength('LONG', 3, 1).pass, true);
  assert.equal(evaluateRelativeStrength('LONG', 0.2, 1.5).pass, false); // -1.3pp
  assert.equal(evaluateRelativeStrength('LONG', 0.8, 1.0).pass, true); // within 0.5pp tolerance
  assert.equal(evaluateRelativeStrength('SHORT', -2, -0.5).pass, true); // weaker than bench
  assert.equal(evaluateRelativeStrength('SHORT', 2, 0.5).pass, false); // outperforming
  assert.equal(evaluateRelativeStrength('LONG', null, 1).pass, false);
  assert.equal(evaluateRelativeStrength('LONG', 1, undefined).pass, false);
  assert.equal(evaluateRelativeStrength('LONG', 0.2, 1.5, { thresholdPct: 2 }).pass, true);
  assert.equal(evaluateRelativeStrength('LONG', 3, 1).relativeStrengthPct, 2);
});

test('relativeStrengthRank: strongest in trade direction first, missing last', () => {
  const ranked = relativeStrengthRank([
    { symbol: 'ETH/USDT', direction: 'LONG', returnPct: 1, benchmarkReturnPct: 1 },
    { symbol: 'SOL/USDT', direction: 'LONG', returnPct: 4, benchmarkReturnPct: 1 },
    { symbol: 'XRP/USDT', direction: 'SHORT', returnPct: -3, benchmarkReturnPct: 1 },
    { symbol: 'DOGE/USDT', direction: 'LONG', returnPct: null, benchmarkReturnPct: 1 }
  ]);
  assert.equal(ranked[0].symbol, 'XRP/USDT'); // RS -4pp is strongest for a short
  assert.equal(ranked[1].symbol, 'SOL/USDT');
  assert.equal(ranked[ranked.length - 1].symbol, 'DOGE/USDT');
  assert.equal(ranked[ranked.length - 1].pass, false);
  assert.deepEqual(ranked.map(r => r.rank), [1, 2, 3, 4]);
});

/* ---------------- correlation clusters ---------------- */

test('correlationCluster: registry spellings map to clusters', () => {
  assert.equal(correlationCluster('BTC/USDT'), 'crypto-majors');
  assert.equal(correlationCluster('BTC-USDT-PERP'), 'crypto-majors');
  assert.equal(correlationCluster('BINANCE:ETHUSDT.P'), 'crypto-majors');
  assert.equal(correlationCluster('SOL/USDT:USDT'), 'crypto-majors');
  assert.equal(correlationCluster('XAU-USDT-PERP'), 'gold');
  assert.equal(correlationCluster('XAU/USD'), 'gold');
  assert.equal(correlationCluster('GOLD'), 'gold');
  assert.equal(correlationCluster('NIFTY50-IDX'), 'india-indices');
  assert.equal(correlationCluster('BANKNIFTY'), 'india-indices');
  assert.equal(correlationCluster('NSE:NIFTY'), 'india-indices');
  assert.equal(correlationCluster('^NSEI'), 'india-indices');
  assert.equal(correlationCluster('SENSEX-IDX'), 'india-indices');
  assert.equal(correlationCluster('RELIANCE.NS'), 'other:RELIANCE.NS');
  assert.equal(correlationCluster(''), 'other:UNKNOWN');
});

test('correlatedConflict: same cluster + same direction conflicts; hedges and cross-cluster do not', () => {
  const open = [{ symbol: 'BTC/USDT', direction: 'LONG' }];
  const conflict = correlatedConflict(open, { symbol: 'ETH/USDT', direction: 'LONG' });
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.cluster, 'crypto-majors');
  assert.equal(conflict.conflictingSymbol, 'BTC/USDT');

  // Opposite direction in-cluster is a hedge, not a second bet.
  assert.equal(correlatedConflict(open, { symbol: 'ETH/USDT', direction: 'SHORT' }).conflict, false);
  // Gold vs crypto: different clusters.
  assert.equal(correlatedConflict(open, { symbol: 'XAU-USDT-PERP', direction: 'LONG' }).conflict, false);
  // India indices cluster together.
  assert.equal(
    correlatedConflict(
      [{ symbol: 'NIFTY50-IDX', side: 'LONG' }],
      { symbol: 'BANKNIFTY-IDX', direction: 'BUY' }
    ).conflict,
    true
  );
  // Distinct other: symbols never conflict; the same symbol does.
  assert.equal(
    correlatedConflict(
      [{ symbol: 'RELIANCE.NS', direction: 'LONG' }],
      { symbol: 'TCS.NS', direction: 'LONG' }
    ).conflict,
    false
  );
  assert.equal(
    correlatedConflict(
      [{ symbol: 'RELIANCE.NS', direction: 'LONG' }],
      { symbol: 'RELIANCE.NS', direction: 'LONG' }
    ).conflict,
    true
  );
  // No open positions -> no conflict. Missing candidate data fails closed.
  assert.equal(correlatedConflict([], { symbol: 'BTC/USDT', direction: 'LONG' }).conflict, false);
  assert.equal(correlatedConflict(open, { symbol: 'ETH/USDT' }).conflict, true);
  assert.equal(correlatedConflict(open, null).conflict, true);
});

/* ---------------- integration shape ---------------- */

test('gradeSetup fills now/symbol from top level and ages order flow by timestamp', () => {
  const input = aplusInput();
  input.orderFlow = {
    timestampMs: utc(14) - 3000,
    cvdDirection: 'BULLISH',
    absorptionDirection: 'BULLISH',
    fundingRatePct: 0.01
  };
  delete input.sessionVolatility.instrument;
  input.sessionVolatility = { atrPercentile: 50, extensionAtr: 0.8, highImpactEventInMinutes: 120 };
  // symbol BTC/USDT at top level implies a global market; now fills session time.
  const r = gradeSetup(input);
  assert.equal(pillarOf(r, 'orderFlow').pass, true);
  assert.equal(pillarOf(r, 'sessionVolatility').pass, true);
  assert.equal(r.grade, 'A+');

  // A short mirror-image setup also grades A+.
  const short = {
    direction: 'SELL',
    symbol: 'ETH/USDT',
    now: utc(8),
    location: { insideZone: true, zoneType: 'VWAP', extensionAtr: 0.6 },
    htfBias: { htfBias: 'BEARISH', regime: 'TRENDING_BEAR', mtfAligned: true },
    trigger: { sweep: true, displacement: true },
    orderFlow: {
      ageMs: 800,
      cvdDirection: 'BEARISH',
      bigTradeDirection: 'BEARISH',
      oiChangePct: 2,
      priceChangePct: -1,
      fundingRatePct: -0.01
    },
    sessionVolatility: {
      instrument: { marketType: 'binance_spot', timezone: 'UTC' },
      atrPercentile: 55,
      extensionAtr: 0.6,
      highImpactEventInMinutes: null
    },
    rrCost: { entry: 100, stopLoss: 102, takeProfit: 95, roundTripCostFrac: 0.0013 }
  };
  const rs = gradeSetup(short);
  assert.equal(rs.grade, 'A+');
  assert.equal(rs.canOpen, true);
  assert.ok(
    pillarOf(rs, 'sessionVolatility').reasons.some(x => x === 'news calendar unavailable')
  );
});
