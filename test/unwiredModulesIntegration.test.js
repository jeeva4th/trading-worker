const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const { CandleSyncService } = require('../dist/connectors/candleSync');
const { createBrokerRouter } = require('../dist/engine/brokerAdapter');
const { ExecutionEngine } = require('../dist/engine/executionEngine');
const { PaperTrader } = require('../dist/engine/paperTrader');
const { MlEntryGate, MlProcessSupervisor } = require('../dist/intelligence/mlEntryGate');

test('CandleSyncService sliding store seeds, updates live bars, and deduplicates', () => {
  const sync = new CandleSyncService();
  const base = 1700000000000;
  const seeded = [];
  for (let i = 0; i < 40; i++) {
    seeded.push({ timestamp: base + i * 60000, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 10 });
  }
  sync.seedCandles('BTC/USDT', '1m', seeded, 50);
  sync.upsertLiveCandle('BTC/USDT', '1m', { timestamp: base + 39 * 60000, open: 139, high: 145, low: 139, close: 144, volume: 25 }, 50);
  sync.upsertLiveCandle('BTC/USDT', '1m', { timestamp: base + 40 * 60000, open: 144, high: 146, low: 143, close: 145.5, volume: 12 }, 50);

  const got = sync.getCandles('BTC/USDT', '1m', 50);
  assert.ok(got && got.length === 41);
  assert.equal(got[39].close, 144);
  assert.equal(got[40].close, 145.5);
});

test('BrokerRouter defaults to paper and fails closed for unconfigured external brokers', async () => {
  const router = createBrokerRouter(() => ({
    equity: 12000,
    cashBalance: 10000,
    positions: [],
    trades: []
  }));
  const st = await router.getStatus();
  assert.equal(st.activeMode, 'paper');
  assert.equal(st.balance.equity, 12000);
  assert.equal(st.reconciliation.inSync, true);

  const { binanceTestnet } = router.getAllAdapters();
  const res = await binanceTestnet.submitOrder({
    symbol: 'BTC/USDT',
    side: 'LONG',
    quantity: 0.1,
    orderType: 'MARKET'
  });
  assert.equal(res.accepted, false);
  assert.equal(res.status, 'REJECTED');
});

test('ExecutionEngine enforces timeStopBars only when bestR < 0.5', () => {
  const engine = new ExecutionEngine(1000);
  const posLow = {
    symbol: 'BTC/USDT',
    side: 'LONG',
    entryPrice: 100,
    amount: 1,
    entryTime: Date.now(),
    stopLoss: 95,
    takeProfit: 115,
    initialRisk: 5,
    mfePrice: 101.5, // +0.3R < 0.5R
    barsHeld: 12
  };
  const dExit = engine.evaluatePositionBar(
    posLow,
    { open: 100, high: 100.5, low: 99.5, close: 100.2 },
    2,
    { type: 'HOLD', price: 100.2, timestamp: Date.now(), reason: '' },
    { timeStopBars: 10, useTrailingStop: false, partialTpEnabled: false }
  );
  assert.equal(dExit.action, 'CLOSE');
  assert.match(dExit.exitReason || '', /Time stop/i);

  const posWinner = { ...posLow, mfePrice: 104 }; // +0.8R >= 0.5R
  const dKeep = engine.evaluatePositionBar(
    posWinner,
    { open: 103, high: 103.5, low: 102.5, close: 103.2 },
    2,
    { type: 'HOLD', price: 103.2, timestamp: Date.now(), reason: '' },
    { timeStopBars: 10, useTrailingStop: false, partialTpEnabled: false }
  );
  assert.equal(dKeep.action, 'NONE');
});

test('PaperTrader exposes expectancy autopsy and blocks stop widening', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-unwired-'));
  try {
    const trader = new PaperTrader('binance', tmpDir);
    const autopsy = trader.getExpectancyAutopsy();
    assert.ok(autopsy.stats);
    assert.ok(autopsy.shadows);
    assert.ok(Array.isArray(autopsy.armedRetestOrders));

    // Seed an open position to verify validateStopChange rejects widening
    const st = trader.getState();
    st.positions = [{
      symbol: 'BTC/USDT',
      side: 'LONG',
      entryPrice: 100,
      amount: 1,
      entryTime: Date.now(),
      stopLoss: 95,
      takeProfit: 115,
      initialRisk: 5
    }];
    // Write into internal state through save/reload? Check via manual state file
    const stateFile = path.join(tmpDir, 'paper_state.json');
    fs.writeFileSync(stateFile, JSON.stringify(st), 'utf8');
    trader.reloadFromDisk();
    assert.throws(() => trader.updatePositionTargets({ symbol: 'BTC/USDT', stopLoss: 90 }), /Widening a stop is blocked/i);
    const tightened = trader.updatePositionTargets({ symbol: 'BTC/USDT', stopLoss: 97 });
    assert.equal(tightened.positions[0].stopLoss, 97);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MlProcessSupervisor returns safe offline status when disabled', async () => {
  const gate = new MlEntryGate({ enabled: false, serviceUrl: 'http://127.0.0.1:49999' });
  const sup = new MlProcessSupervisor(gate);
  assert.equal(sup.startIfEnabled(), false);
  const health = await sup.checkHealth();
  assert.equal(health.enabled, false);
  assert.equal(health.running, false);
  assert.equal(health.healthy, false);
});
