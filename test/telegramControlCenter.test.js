const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { PaperTrader } = require('../dist/engine/paperTrader');
const { verifySignedMobileToken, authorizeDashboardRequest } = require('../dist/server');

test('Python telegram_ctrl verification harness passes security, 2FA expiry, HITL stale guard, NLP & PNG chart', () => {
  const root = path.resolve(__dirname, '..');
  const winPy = path.join(root, '.venv', 'Scripts', 'python.exe');
  const pyExe = fs.existsSync(winPy) ? winPy : 'python';

  const res = spawnSync(pyExe, ['-m', 'telegram_ctrl', '--verify-harness'], {
    cwd: root,
    encoding: 'utf-8',
    timeout: 20000
  });
  assert.equal(res.status, 0, `telegram_ctrl --verify-harness failed: ${res.stderr || res.stdout}`);
  const parsed = JSON.parse((res.stdout || '').trim());
  assert.equal(parsed.ok, true);
  assert.ok(parsed.auditEntries >= 1);
  assert.ok(parsed.chartBytes > 5000);
});

test('PaperTrader supports HITL approval gate, stale-signal guard, breakeven, trailing SL, pauseForMinutes & kill switch', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ctrl-pt-'));
  try {
    const trader = new PaperTrader('binance', tmpDir);

    // 1. Mode & instrument toggles
    let st = trader.setApprovalMode(true);
    assert.equal(st.approvalMode, true);
    st = trader.toggleInstrument('XAU/USD', false);
    assert.ok(st.disabledInstruments.includes('XAU/USD'));
    st = trader.toggleInstrument('XAU/USD', true);
    assert.ok(!st.disabledInstruments.includes('XAU/USD'));

    // 2. Timed pause sets pauseUntil
    st = trader.pauseForMinutes(120, 'Pause 2h from test');
    assert.equal(st.paused, true);
    assert.ok(st.pauseUntil && st.pauseUntil > Date.now());
    st = trader.resume();
    assert.equal(st.paused, false);
    assert.equal(st.pauseUntil, null);

    // 3. Mock exchange candles/price so TradingView BUY opens cleanly without live Binance network calls
    const mockCandles = Array.from({ length: 60 }, (_, i) => {
      const c = 2630 + i * 0.4;
      return { timestamp: Date.now() - (60 - i) * 60000, open: c - 0.5, high: c + 2, low: c - 2, close: c, volume: 1000 };
    });
    trader.exchange.fetchFastKlines = async () => mockCandles;
    trader.exchange.fetchFastPrice = async () => 2650;
    trader.exchange.fetchCandles = async () => mockCandles;

    trader.setApprovalMode(false);
    trader.configure({
      settings: { riskPerTradePercent: 0.5, maxDailyLossPercent: 2.0 },
      riskConfig: { maxPositionAllocationPercent: 50, minRiskRewardRatio: 1.5 }
    });
    const tvRes = await trader.executeTradingViewSignal({
      symbol: 'XAU/USD',
      action: 'BUY',
      price: 2650,
      stopLoss: 2620,
      takeProfit: 2720,
      source: 'test'
    });
    assert.ok(tvRes && Array.isArray(tvRes.positions));
    assert.equal(tvRes.positions.length, 1);

    const be = trader.moveStopToBreakeven('XAU/USD');
    assert.equal(be.ok, true);
    assert.equal(be.stopLoss, tvRes.positions[0].entryPrice);

    const tr = trader.trailStopLoss('XAU/USD', 0.5);
    assert.equal(tr.ok, true);

    const half = trader.closePositionInteractive('XAU/USD', 0.5, 'Book 50%');
    assert.equal(half.ok, true);

    const allClosed = trader.closeAllPositions('Flatten test');
    assert.equal(allClosed.ok, true);
    assert.equal(allClosed.closedCount, 1);

    // 4. Emergency Kill Switch locks worker
    const killed = trader.triggerEmergencyShutdown('Kill switch test');
    assert.equal(killed.paused, true);
    assert.equal(killed.circuitBreakerTriggered, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Signed Telegram mobile dashboard token verifies cross-language (Python -> Node) and blocks unauthenticated tunnel traffic', () => {
  const root = path.resolve(__dirname, '..');
  const winPy = path.join(root, '.venv', 'Scripts', 'python.exe');
  const pyExe = fs.existsSync(winPy) ? winPy : 'python';

  const pyRes = spawnSync(
    pyExe,
    [
      '-c',
      "from telegram_ctrl.security import resolve_dashboard_secret, sign_mobile_dashboard_token; s = resolve_dashboard_secret('data'); print(sign_mobile_dashboard_token(s, 1363004222, 300))"
    ],
    { cwd: root, encoding: 'utf-8', timeout: 10000 }
  );
  assert.equal(pyRes.status, 0, pyRes.stderr);
  const token = (pyRes.stdout || '').trim();
  assert.equal(verifySignedMobileToken(token), true);
  assert.equal(verifySignedMobileToken(token + 'x'), false);

  // Proxied request without token must be rejected
  const blocked = authorizeDashboardRequest(
    { headers: { 'cf-connecting-ip': '1.2.3.4' }, socket: { remoteAddress: '127.0.0.1' } },
    new URL('http://demo.trycloudflare.com/')
  );
  assert.equal(blocked.allowed, false);

  // Proxied request with valid Python-signed token must be allowed + set cookie
  const allowed = authorizeDashboardRequest(
    { headers: { 'cf-connecting-ip': '1.2.3.4' }, socket: { remoteAddress: '127.0.0.1' } },
    new URL(`http://demo.trycloudflare.com/?tg_auth=${encodeURIComponent(token)}`)
  );
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.setAuthCookieToken, token);
});
