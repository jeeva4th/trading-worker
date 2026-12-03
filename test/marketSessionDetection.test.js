'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  detectMarketSession,
  getMarketSessionStatus,
  MarketIntelligenceEngine
} = require('../dist/intelligence/marketRegime');

// Helper: construct exact UTC epoch from an Asia/Kolkata (IST, UTC+05:30) wall-clock time
function istMs(dateStr, hh, mm) {
  const iso = `${dateStr}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`;
  return Date.parse(iso);
}

// 2026-12-03 is a Thursday (regular trading day, not a holiday)
const TRADING_DAY = '2026-12-03';

test('Indian market session detection: 9:14 AM IST -> MARKET_CLOSED', () => {
  const ts = istMs(TRADING_DAY, 9, 14);
  assert.equal(detectMarketSession('NIFTY50', ts), 'MARKET_CLOSED');
  assert.equal(detectMarketSession('SENSEX', ts), 'MARKET_CLOSED');
  assert.equal(getMarketSessionStatus('NIFTY50', ts).isOpen, false);
});

test('Indian market session detection: 9:15 AM IST -> market open (NSE_OPEN_VOL)', () => {
  const ts = istMs(TRADING_DAY, 9, 15);
  assert.equal(detectMarketSession('NIFTY50', ts), 'NSE_OPEN_VOL');
  assert.equal(detectMarketSession('SENSEX', ts), 'NSE_OPEN_VOL');
  assert.equal(getMarketSessionStatus('NIFTY50', ts).isOpen, true);
});

test('Indian market session detection: 3:15 PM IST -> NSE_ACTIVE / BSE_ACTIVE', () => {
  const ts = istMs(TRADING_DAY, 15, 15);
  assert.equal(detectMarketSession('NIFTY50', ts), 'NSE_ACTIVE');
  assert.equal(detectMarketSession('SENSEX', ts), 'BSE_ACTIVE');
  assert.equal(getMarketSessionStatus('NIFTY50', ts).isOpen, true);
});

test('Indian market session detection: 3:30 PM IST -> MARKET_CLOSED (never NSE_ACTIVE or BSE_ACTIVE)', () => {
  const ts = istMs(TRADING_DAY, 15, 30);
  const nse = detectMarketSession('NIFTY50', ts);
  const bse = detectMarketSession('SENSEX', ts);
  assert.equal(nse, 'MARKET_CLOSED');
  assert.equal(bse, 'MARKET_CLOSED');
  assert.notEqual(nse, 'NSE_ACTIVE');
  assert.notEqual(bse, 'BSE_ACTIVE');
  assert.equal(getMarketSessionStatus('NIFTY50', ts).isOpen, false);
});

test('Indian market session detection: 4:07 PM IST -> MARKET_CLOSED (never NSE_ACTIVE or BSE_ACTIVE)', () => {
  const ts = istMs(TRADING_DAY, 16, 7);
  const nse = detectMarketSession('NIFTY50', ts);
  const bse = detectMarketSession('SENSEX', ts);
  assert.equal(nse, 'MARKET_CLOSED');
  assert.equal(bse, 'MARKET_CLOSED');
  assert.notEqual(nse, 'NSE_ACTIVE');
  assert.notEqual(bse, 'BSE_ACTIVE');
});

test('Indian market session detection: weekends and official holidays -> MARKET_CLOSED', () => {
  // Saturday 11:00 AM IST
  const sat = istMs('2026-12-05', 11, 0);
  assert.equal(detectMarketSession('NIFTY50', sat), 'MARKET_CLOSED');
  assert.equal(getMarketSessionStatus('NIFTY50', sat).isWeekend, true);

  // Official holiday: Republic Day 2026-01-26 11:00 AM IST
  const holiday = istMs('2026-01-26', 11, 0);
  assert.equal(detectMarketSession('NIFTY50', holiday), 'MARKET_CLOSED');
  assert.equal(getMarketSessionStatus('NIFTY50', holiday).isHoliday, true);
});

test('MarketIntelligenceEngine reports MARKET_CLOSED at 4:07 PM IST even when last candle is 3:29 PM IST', () => {
  const candles = [];
  const base = istMs(TRADING_DAY, 12, 0);
  for (let i = 0; i < 45; i++) {
    const t = base + i * 180_000;
    candles.push({
      timestamp: Math.min(t, istMs(TRADING_DAY, 15, 29)),
      open: 25600,
      high: 25620,
      low: 25590,
      close: 25610,
      volume: 1000
    });
  }
  const report = MarketIntelligenceEngine.analyze(candles, 'NIFTY50', {
    enforceSessionHours: true,
    sessionTimestampMs: istMs(TRADING_DAY, 16, 7)
  });
  assert.equal(report.session, 'MARKET_CLOSED');
  assert.equal(report.tradeable, false);
});
