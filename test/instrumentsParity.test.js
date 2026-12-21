const test = require('node:test');
const assert = require('node:assert/strict');
const {
  INSTRUMENTS,
  resolveInstrument,
  resolveBinanceTarget,
  alignCandleOpenSec,
  isSessionOpen,
  applyCcxtMarkets,
  formatInstrumentPrice
} = require('../dist/config/instruments');
const {
  CandleSync,
  detectGaps,
  mergeCandles,
  feedHealth,
  buildParityReport
} = require('../dist/connectors/candleSync');

test('registry covers the real traded set with venue-matched tvSymbols', () => {
  const ids = INSTRUMENTS.map(i => i.canonicalId);
  for (const id of ['XAU-USDT-PERP', 'BTC-USDT-SPOT', 'ETH-USDT-SPOT', 'SOL-USDT-SPOT',
    'BNB-USDT-SPOT', 'XRP-USDT-SPOT', 'NIFTY50-IDX', 'BANKNIFTY-IDX', 'SENSEX-IDX',
    'FINNIFTY-IDX', 'MIDCPNIFTY-IDX', 'INDIAVIX-IDX']) {
    assert.ok(ids.includes(id), `missing ${id}`);
  }
  for (const inst of INSTRUMENTS) {
    assert.ok(inst.tvSymbol.includes(':'), `${inst.canonicalId} tvSymbol`);
    assert.ok(!inst.tvSymbol.startsWith('OANDA:'), `${inst.canonicalId} must not chart on OANDA`);
    if (inst.marketType === 'binance_futures') assert.ok(inst.tvSymbol.endsWith('.P'), inst.canonicalId);
    if (inst.marketType === 'binance_spot') assert.ok(inst.tvSymbol.startsWith('BINANCE:'), inst.canonicalId);
    if (inst.timezone === 'Asia/Kolkata') {
      assert.equal(inst.sessionHours.open, '09:15');
      assert.equal(inst.sessionHours.close, '15:30');
      assert.equal(inst.staleAfterMs, 5000);
    } else {
      assert.equal(inst.staleAfterMs, 3000);
    }
  }
});

test('gold aliases all resolve to Binance Futures perp, never OANDA', () => {
  for (const alias of ['XAU', 'XAU/USD', 'XAUUSD', 'XAU/USDT', 'GOLD', 'XAU/USDT:USDT']) {
    const inst = resolveInstrument(alias);
    assert.equal(inst.canonicalId, 'XAU-USDT-PERP', alias);
    assert.equal(inst.ccxtSymbol, 'XAU/USDT:USDT');
    assert.equal(inst.tvSymbol, 'BINANCE:XAUUSDT.P');
    const t = resolveBinanceTarget(alias);
    assert.deepEqual([t.restSymbol, t.isFuture], ['XAUUSDT', true]);
  }
});

test('binance target resolution matches legacy connector behavior', () => {
  assert.deepEqual(
    (({ restSymbol, isFuture, ccxtSymbol }) => [restSymbol, isFuture, ccxtSymbol])(resolveBinanceTarget('BTC/USDT')),
    ['BTCUSDT', false, 'BTC/USDT']);
  assert.deepEqual(
    (({ restSymbol, isFuture, ccxtSymbol }) => [restSymbol, isFuture, ccxtSymbol])(resolveBinanceTarget('BTC/USDT:USDT')),
    ['BTCUSDT', true, 'BTC/USDT:USDT']);
  assert.equal(resolveBinanceTarget('ETH/USDT').isFuture, false);
  assert.equal(resolveInstrument('RELIANCE.NS').tvSymbol, 'NSE:RELIANCE');
  assert.equal(resolveInstrument('NSE:TCS').dataTicker, 'TCS.NS');
  assert.equal(resolveInstrument('BTC').canonicalId, 'BTC-USDT-SPOT');
  assert.equal(resolveInstrument('NOT A SYMBOL!!'), null);
});

test('NSE candle alignment anchors to 09:15 IST, crypto to UTC', () => {
  const nifty = resolveInstrument('NIFTY50');
  // 2026-12-18 10:07 IST = 04:37 UTC. 15m bar must open 10:00 IST (04:30 UTC),
  // anchored from 09:15 (09:15,09:30,09:45,10:00) — same as TradingView.
  const epoch = Date.UTC(2026, 11, 18, 4, 37, 0) / 1000;
  assert.equal(alignCandleOpenSec(nifty, 900, epoch), Date.UTC(2026, 11, 18, 4, 30, 0) / 1000);
  const btc = resolveInstrument('BTC/USDT');
  assert.equal(alignCandleOpenSec(btc, 900, epoch), Date.UTC(2026, 11, 18, 4, 30, 0) / 1000);
  // Daily NSE bar opens at IST midnight = 18:30 UTC previous day.
  assert.equal(alignCandleOpenSec(nifty, 86400, epoch), Date.UTC(2026, 11, 17, 18, 30, 0) / 1000);
});

test('session open: NSE weekday hours IST, crypto always open', () => {
  const nifty = resolveInstrument('NIFTY50');
  // Fri 2026-12-18 10:00 IST = 04:30 UTC -> open; 16:00 IST -> closed; Sat -> closed.
  assert.equal(isSessionOpen(nifty, new Date(Date.UTC(2026, 11, 18, 4, 30))), true);
  assert.equal(isSessionOpen(nifty, new Date(Date.UTC(2026, 11, 18, 10, 30))), false);
  assert.equal(isSessionOpen(nifty, new Date(Date.UTC(2026, 11, 19, 4, 30))), false);
  assert.equal(isSessionOpen(resolveInstrument('BTC/USDT'), new Date(Date.UTC(2026, 11, 19, 4, 30))), true);
});

test('CCXT hydration: tick-size and decimal-places modes, fallbacks flagged', () => {
  const xrp = resolveInstrument('XRP/USDT');
  assert.equal(xrp.precisionSource, 'fallback');
  const n = applyCcxtMarkets({
    'XRP/USDT': { symbol: 'XRP/USDT', precision: { price: 0.0001, amount: 0.1 }, limits: { amount: { min: 0.1 } } },
    'BTC/USDT': { symbol: 'BTC/USDT', precision: { price: 2, amount: 5 }, limits: { amount: { min: 0.00001 } } }
  });
  assert.equal(n, 2);
  assert.equal(xrp.precisionSource, 'ccxt');
  assert.equal(xrp.tickSize, 0.0001);
  assert.equal(xrp.pricePrecision, 4);
  const btc = resolveInstrument('BTC/USDT');
  assert.equal(btc.pricePrecision, 2);
  assert.equal(btc.tickSize, 0.01);
  assert.equal(btc.qtyStep, 0.00001);
  assert.equal(applyCcxtMarkets(null), 0);
  assert.equal(formatInstrumentPrice(xrp, 2.5), '2.5000');
});

const candle = (ts, close) => ({ timestamp: ts, open: close, high: close, low: close, close, volume: 1 });

test('candleSync: monotonic ingest, dedup forming, drop out-of-order, gap report', () => {
  const sync = new CandleSync();
  const t0 = Date.UTC(2026, 11, 18, 0, 0);
  assert.equal(sync.ingest('BTC/USDT', '1h', candle(t0, 100)).accepted, true);
  const upd = sync.ingest('BTC/USDT', '1h', candle(t0, 101));
  assert.equal(upd.updatedForming, true);
  assert.equal(sync.getLatest('BTC/USDT', '1h').close, 101);
  assert.equal(sync.getLatest('BTC/USDT', '1h').time, t0 / 1000);
  const ooo = sync.ingest('BTC/USDT', '1h', candle(t0 - 3600_000, 99));
  assert.equal(ooo.accepted, false);
  assert.equal(ooo.reason, 'out-of-order');
  const gap = sync.ingest('BTC/USDT', '1h', candle(t0 + 3 * 3600_000, 103));
  assert.equal(gap.gap.missingBars, 2);
  assert.equal(sync.stats('BTC/USDT', '1h').droppedOutOfOrder, 1);
  assert.equal(sync.ingest('BTC/USDT', '1h', candle(t0 + 4 * 3600_000, NaN)).accepted, false);
});

test('mergeCandles dedupes by open and sorts; detectGaps finds holes', () => {
  const t0 = Date.UTC(2026, 11, 18, 0, 0);
  const merged = mergeCandles(
    [candle(t0 + 3600_000, 2), candle(t0, 1)],
    [candle(t0 + 3600_000, 22), candle(t0 + 3 * 3600_000, 4)]
  );
  assert.deepEqual(merged.map(c => c.close), [1, 22, 4]);
  const gaps = detectGaps(merged, 3600_000);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].missingBars, 1);
});

test('parity report: explicit stale/unavailable, no fabricated numbers', () => {
  const inst = resolveInstrument('XAU/USD');
  const report = buildParityReport(inst, 'XAU/USD', '1h', {
    candle: null,
    lastPrice: null,
    spreadBps: null,
    latencyMs: 12,
    health: feedHealth(null, inst.staleAfterMs),
    sessionOpen: true,
    source: 'unavailable'
  });
  assert.equal(report.ok, false);
  assert.equal(report.candle, null);
  assert.equal(report.stale, true);
  assert.equal(report.tvSymbol, 'BINANCE:XAUUSDT.P');
  assert.ok(report.warnings.some(w => w.includes('No live candle')));
  const fresh = feedHealth(Date.now(), 3000);
  assert.equal(fresh.stale, false);
  assert.equal(feedHealth(Date.now() - 4000, 3000).stale, true);
  assert.equal(feedHealth(Date.now() - 4000, 5000).stale, false); // NSE limit
});
