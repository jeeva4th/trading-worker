const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULT_EXPECTANCY_CONFIG,
  ExpectancyTracker,
  bucketKey,
  bucketStats,
  isBucketDisabled,
  explainBucket,
  scoreShadow,
  autopsyStats,
  dailyTradeCapCheck,
  drawdownSizeMultiplier,
} = require('../dist/engine/expectancyTracker');

let seq = 0;
function closed(overrides = {}) {
  seq += 1;
  const realizedR = overrides.realizedR ?? 1;
  return {
    id: `t${seq}`,
    closedAt: '2026-12-19T10:00:00.000Z',
    setupFamily: 'vwap-reclaim',
    grade: 'A',
    session: 'NY',
    regime: 'trend',
    symbol: 'XAU/USD',
    realizedR,
    won: realizedR > 0,
    ...overrides,
  };
}
const many = (n, overrides) => Array.from({ length: n }, () => closed(overrides));
const tag = { setupFamily: 'vwap-reclaim', grade: 'A', session: 'NY' };
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('config defaults: 30-trade disable floor, 3/day cap, 2-loss 60m cooldown', () => {
  assert.equal(DEFAULT_EXPECTANCY_CONFIG.minTradesForDisable, 30);
  assert.equal(DEFAULT_EXPECTANCY_CONFIG.maxTradesPerDay, 3);
  assert.equal(DEFAULT_EXPECTANCY_CONFIG.cooldownAfterLosses, 2);
  assert.equal(DEFAULT_EXPECTANCY_CONFIG.cooldownMinutes, 60);
  assert.equal(bucketKey(tag), 'vwap-reclaim|A|NY');
});

test('bucket math: winRate, avgR = expectancyR, profit factor', () => {
  const records = [
    closed({ realizedR: 2 }), closed({ realizedR: 2 }), closed({ realizedR: -1 }), closed({ realizedR: -1 }),
    closed({ realizedR: 2, grade: 'B' }),
  ];
  const stats = bucketStats(records);
  assert.equal(stats.length, 2);
  const a = stats.find((s) => s.key === 'vwap-reclaim|A|NY');
  assert.equal(a.trades, 4);
  assert.equal(a.wins, 2);
  assert.equal(a.losses, 2);
  close(a.winRate, 0.5);
  close(a.totalR, 2);
  close(a.avgR, 0.5);
  close(a.expectancyR, a.avgR);
  close(a.grossWinR, 4);
  close(a.grossLossR, 2); // positive magnitude
  close(a.profitFactor, 2);
  assert.equal(a.disabled, false);
});

test('profit factor is null (never Infinity) when there are no losses', () => {
  const [bucket] = bucketStats(many(5, { realizedR: 1.5 }));
  assert.equal(bucket.profitFactor, null);
  assert.equal(JSON.parse(JSON.stringify(bucket)).profitFactor, null);
  close(bucket.winRate, 1);
});

test('auto-disable: 30 negative trades disables, 29 does not, 30 positive does not', () => {
  assert.equal(isBucketDisabled(many(29, { realizedR: -1 }), tag), false);
  assert.match(explainBucket(many(29, { realizedR: -1 }), tag).reason, /too small/);

  const negative30 = many(30, { realizedR: -0.5 });
  assert.equal(isBucketDisabled(negative30, tag), true);
  assert.match(explainBucket(negative30, tag).reason, /auto-disabled/);

  // Mixed but net negative at exactly 30 also disables (PF < 1).
  const mixed = [...many(10, { realizedR: 1 }), ...many(20, { realizedR: -1 })];
  assert.equal(isBucketDisabled(mixed, tag), true);

  const positive30 = [...many(15, { realizedR: 2 }), ...many(15, { realizedR: -1 })];
  assert.equal(isBucketDisabled(positive30, tag), false);

  // Unknown bucket is enabled; stats-array input works too.
  assert.equal(isBucketDisabled([], tag), false);
  assert.equal(isBucketDisabled(bucketStats(negative30), tag), true);
});

test('manual re-enable: probation, then re-disable only if new trades stay negative', () => {
  const tracker = new ExpectancyTracker();
  for (const r of many(30, { realizedR: -1 })) tracker.recordClosed(r);
  assert.equal(tracker.isDisabled(tag), true);

  const rec = tracker.reEnableBucket(tag);
  assert.equal(rec.tradeCountAtReEnable, 30);
  assert.equal(tracker.isDisabled(tag), false);
  assert.match(tracker.explain(tag).reason, /probation/);

  // 9 more losers: still probation (< 10 new trades).
  for (const r of many(9, { realizedR: -1 })) tracker.recordClosed(r);
  assert.equal(tracker.isDisabled(tag), false);

  // 10th new loser: post-re-enable slice is negative => re-disabled.
  tracker.recordClosed(closed({ realizedR: -1 }));
  assert.equal(tracker.isDisabled(tag), true);
  assert.match(tracker.explain(tag).reason, /re-disabled/);
});

test('manual re-enable: positive probation slice keeps bucket enabled', () => {
  const tracker = new ExpectancyTracker();
  for (const r of many(30, { realizedR: -1 })) tracker.recordClosed(r);
  tracker.reEnableBucket('vwap-reclaim|A|NY');
  for (const r of many(10, { realizedR: 2 })) tracker.recordClosed(r);
  assert.equal(tracker.isDisabled(tag), false);
  assert.match(tracker.explain(tag).reason, /post-re-enable expectancy/);
});

const longShadow = {
  id: 's1', recordedAt: '2026-12-19T10:00:00.000Z', direction: 'LONG',
  entry: 100, stopLoss: 99, takeProfit: 102, reason: 'B grade',
  setupFamily: 'vwap-reclaim', grade: 'B', session: 'NY', regime: 'trend', symbol: 'XAU/USD',
};
const bar = (high, low, closePrice, ts) => ({ timestamp: ts, open: closePrice, high, low, close: closePrice, volume: 1 });

test('shadow scorer: TP first touch (long) = +2R', () => {
  const score = scoreShadow(longShadow, [bar(100.5, 99.5, 100.4), bar(102.1, 100, 101.8)]);
  assert.equal(score.status, 'TP');
  close(score.realizedR, 2);
  assert.equal(score.barsHeld, 2);
});

test('shadow scorer: SL first touch (long) = -1R', () => {
  const score = scoreShadow(longShadow, [bar(100.5, 98.9, 99.2), bar(103, 100, 102.5)]);
  assert.equal(score.status, 'SL');
  close(score.realizedR, -1);
  assert.equal(score.barsHeld, 1);
});

test('shadow scorer: same bar touches both TP and SL => SL (conservative)', () => {
  const score = scoreShadow(longShadow, [bar(102.5, 98.5, 101)]);
  assert.equal(score.status, 'SL');
  close(score.realizedR, -1);
});

test('shadow scorer: expiry marks to close, long and short', () => {
  const longScore = scoreShadow(longShadow, [bar(100.4, 99.6, 100.5), bar(100.6, 99.7, 100.25)]);
  assert.equal(longScore.status, 'EXPIRED');
  close(longScore.realizedR, 0.25);

  const shortShadow = { ...longShadow, direction: 'SHORT', stopLoss: 101, takeProfit: 98 };
  const shortScore = scoreShadow(shortShadow, [bar(100.4, 99.6, 99.5)]);
  assert.equal(shortScore.status, 'EXPIRED');
  close(shortScore.realizedR, 0.5); // fell 0.5 with 1R risk

  const shortTp = scoreShadow(shortShadow, [bar(100.2, 97.9, 98.1)]);
  assert.equal(shortTp.status, 'TP');
  close(shortTp.realizedR, 2);
});

test('shadow scorer: maxBars not reached => OPEN; invalid levels throw', () => {
  const open = scoreShadow(longShadow, [bar(100.4, 99.6, 100.2)], { maxBars: 10 });
  assert.equal(open.status, 'OPEN');
  assert.equal(open.realizedR, undefined);
  assert.throws(() => scoreShadow({ ...longShadow, stopLoss: 100 }, [bar(101, 99, 100)]), /invalid levels/);
});

test('shadowStats: false-negative expectancy by grade and reason', () => {
  const tracker = new ExpectancyTracker();
  tracker.recordShadow({ ...longShadow, id: 'a', grade: 'B', reason: 'B grade' });
  tracker.recordShadow({ ...longShadow, id: 'b', grade: 'B', reason: 'B grade' });
  tracker.recordShadow({ ...longShadow, id: 'c', grade: 'C', reason: 'disabled bucket' });
  tracker.recordShadow({ ...longShadow, id: 'd', grade: 'A', reason: 'rejected: news gate' });
  tracker.resolveShadow('a', { status: 'TP', realizedR: 2 });
  tracker.resolveShadow('b', { status: 'SL', realizedR: -1 });
  tracker.resolveShadow('c', { status: 'TP', realizedR: 2 });
  // d stays OPEN

  const stats = tracker.shadowStats();
  assert.equal(stats.total, 4);
  assert.equal(stats.open, 1);
  assert.equal(stats.resolved, 3);
  close(stats.byGrade.B.expectancyR, 0.5); // skipped B grades would have made +0.5R/trade
  close(stats.byGrade.B.winRate, 0.5);
  close(stats.byGrade.C.expectancyR, 2);
  assert.equal(stats.byReason['disabled bucket'].resolved, 1);
  assert.equal(stats.byReason['rejected: news gate'].open, 1);
  assert.equal(tracker.resolveShadow('missing', { status: 'TP', realizedR: 1 }), null);
});

test('persistence: round-trip through tmp file, incl. re-enable state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'expectancy-'));
  const file = path.join(dir, 'nested', 'expectancy.json');
  const tracker = new ExpectancyTracker(file);
  assert.match(tracker.loadWarning, /not found/); // missing file: empty + warning, no throw
  for (const r of many(30, { realizedR: -1 })) tracker.recordClosed(r);
  tracker.recordShadow({ ...longShadow, id: 'keep' });
  tracker.reEnableBucket(tag);
  assert.ok(fs.existsSync(file));

  const reloaded = new ExpectancyTracker(file);
  assert.equal(reloaded.loadedFromDisk, true);
  assert.equal(reloaded.loadWarning, null);
  assert.equal(reloaded.getClosed().length, 30);
  assert.equal(reloaded.getShadows().length, 1);
  assert.equal(reloaded.isDisabled(tag), false); // probation survived restart
  assert.equal(reloaded.getReEnabled()['vwap-reclaim|A|NY'].tradeCountAtReEnable, 30);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('persistence: corrupt file recovers empty with warning, never throws', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'expectancy-'));
  const file = path.join(dir, 'expectancy.json');
  fs.writeFileSync(file, '{not json!!', 'utf8');
  const tracker = new ExpectancyTracker(file);
  assert.match(tracker.loadWarning, /corrupt/);
  assert.equal(tracker.getClosed().length, 0);
  tracker.recordClosed(closed({ realizedR: 1 })); // still usable, overwrites corrupt file
  assert.equal(new ExpectancyTracker(file).getClosed().length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('daily cap: 3 trades max, revenge cooldown after 2 losses', () => {
  assert.equal(dailyTradeCapCheck({ tradesToday: 2 }).allowed, true);
  assert.equal(dailyTradeCapCheck({ tradesToday: 2 }).remainingTrades, 1);

  const capped = dailyTradeCapCheck({ tradesToday: 3 });
  assert.equal(capped.allowed, false);
  assert.match(capped.reason, /daily cap/);

  const cooling = dailyTradeCapCheck({ tradesToday: 2, consecutiveLosses: 2, minutesSinceLastLoss: 20 });
  assert.equal(cooling.allowed, false);
  assert.equal(cooling.cooldownRemainingMinutes, 40);
  assert.match(cooling.reason, /revenge cooldown/);

  assert.equal(
    dailyTradeCapCheck({ tradesToday: 2, consecutiveLosses: 2, minutesSinceLastLoss: 60 }).allowed,
    true
  );
  assert.equal(
    dailyTradeCapCheck({ tradesToday: 1, consecutiveLosses: 1, minutesSinceLastLoss: 0 }).allowed,
    true
  );
  // Unknown time since last loss fails closed during a loss streak.
  assert.equal(dailyTradeCapCheck({ tradesToday: 1, consecutiveLosses: 3 }).allowed, false);
});

test('drawdown multiplier tiers: >-3% full, -3..-6% half, <=-6% quarter, never >1', () => {
  assert.equal(drawdownSizeMultiplier(2), 1);
  assert.equal(drawdownSizeMultiplier(0), 1);
  assert.equal(drawdownSizeMultiplier(-2.99), 1);
  assert.equal(drawdownSizeMultiplier(-3), 0.5);
  assert.equal(drawdownSizeMultiplier(-5.99), 0.5);
  assert.equal(drawdownSizeMultiplier(-6), 0.25);
  assert.equal(drawdownSizeMultiplier(-20), 0.25);
  assert.equal(drawdownSizeMultiplier(NaN), 0.25); // fail safe
});

test('autopsy aggregates: MFE/MAE winners vs losers and capture ratio', () => {
  const records = [
    closed({ realizedR: 1.5, mfeR: 3, maeR: -0.2 }),
    closed({ realizedR: 1, mfeR: 2, maeR: -0.4 }),
    closed({ realizedR: -1, mfeR: 0.5, maeR: -1 }),
    closed({ realizedR: 2 }), // no excursion data: excluded
  ];
  const autopsy = autopsyStats(records);
  assert.equal(autopsy.sampleSize, 3);
  close(autopsy.avgMfeWinners, 2.5);
  close(autopsy.avgMfeLosers, 0.5);
  close(autopsy.avgMaeWinners, -0.3);
  close(autopsy.avgMaeLosers, -1);
  close(autopsy.captureRatio, 2.5 / 5); // captured half the winners' excursion

  const empty = autopsyStats([]);
  assert.equal(empty.sampleSize, 0);
  assert.equal(empty.captureRatio, null);
});

test('tracker stats: totals + disabled bucket list', () => {
  const tracker = new ExpectancyTracker();
  for (const r of many(30, { realizedR: -1 })) tracker.recordClosed(r);
  tracker.recordClosed(closed({ realizedR: 3, grade: 'A+', mfeR: 4, maeR: -0.1 }));
  const stats = tracker.stats();
  assert.equal(stats.totals.trades, 31);
  close(stats.totals.totalR, -27);
  assert.deepEqual(stats.disabledBuckets, ['vwap-reclaim|A|NY']);
  assert.equal(stats.autopsy.sampleSize, 1);
  assert.throws(() => tracker.recordClosed(closed({ realizedR: NaN })), /finite/);
});
