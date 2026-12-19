const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { TelegramSecurityGuard } = require('../dist/telegram/auth');
const { TieredTelegramRouter, isWithinIstQuietHours } = require('../dist/telegram/notifier');
const { HitlTelegramManager } = require('../dist/telegram/hitl');
const { parseNaturalLanguageIntent, detectSolanaMint } = require('../dist/telegram/nlRouter');
const { verifyTelegramWebAppInitData } = require('../dist/telegram/miniApp');
const { renderCandlesSnapshotPng } = require('../dist/telegram/chartRenderer');

test('Telegram Security: blocks unauthorized users, forwarded commands, and expired 2-step nonces', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-tg-sec-'));
  const guard = new TelegramSecurityGuard(tmpDir, {
    allowedUserIds: ['111222333'],
    allowedChatIds: ['111222333'],
    nonceTtlMs: 30_000
  });

  // Unauthorized user blocked
  assert.equal(guard.isAuthorized({ userId: '999999', chatId: '111222333' }).ok, false);
  // Forwarded command blocked even from authorized user
  assert.equal(guard.isAuthorized({ userId: '111222333', chatId: '111222333', isForwarded: true }).ok, false);
  // Authorized direct user allowed
  assert.equal(guard.isAuthorized({ userId: '111222333', chatId: '111222333' }).ok, true);

  // 2-step nonce confirmation
  const t0 = 1_700_000_000_000;
  const pending = guard.createPendingAction('KILL_SWITCH', {}, '111222333', t0);
  // Expired after 31s -> rejected
  const expired = guard.consumePendingAction(pending.nonce, '111222333', t0 + 31_000);
  assert.equal(expired.ok, false);
  assert.match(expired.reason, /expired/i);

  // Fresh nonce succeeds once, then single-use blocks replay
  const p2 = guard.createPendingAction('CLOSE_ALL', {}, '111222333', t0);
  assert.equal(guard.consumePendingAction(p2.nonce, '999999', t0 + 1000).ok, false); // wrong user
  const p3 = guard.createPendingAction('CLOSE_ALL', {}, '111222333', t0);
  assert.equal(guard.consumePendingAction(p3.nonce, '111222333', t0 + 5000).ok, true);
  assert.equal(guard.consumePendingAction(p3.nonce, '111222333', t0 + 6000).ok, false); // replay blocked
});

test('HITL Manager: expired proposal buttons cannot execute trades', () => {
  const hitl = new HitlTelegramManager();
  const now = 1_700_000_000_000;
  // Simulate tracked proposal via internal map for unit verification
  hitl.tracked.set('prop_1', {
    proposalId: 'prop_1',
    symbol: 'BTC/USDT',
    chatId: '111222333',
    messageId: 42,
    isPhoto: true,
    expiresAtMs: now + 60_000,
    resolved: false
  });

  assert.equal(hitl.canExecuteProposal('prop_1', now + 10_000).ok, true);
  assert.equal(hitl.canExecuteProposal('prop_1', now + 65_000).ok, false);

  hitl.markResolved('prop_1');
  assert.equal(hitl.canExecuteProposal('prop_1', now + 10_000).ok, false);
});

test('NL Router: auto-detects Solana mints and parses operational commands', () => {
  const mint = 'So11111111111111111111111111111111111111112';
  assert.equal(detectSolanaMint(mint), mint);
  const dexIntent = parseNaturalLanguageIntent(mint);
  assert.equal(dexIntent.type, 'DEX_AUDIT');
  assert.equal(dexIntent.mint, mint);

  const pauseIntent = parseNaturalLanguageIntent('pause bot for 2 hours');
  assert.equal(pauseIntent.type, 'PAUSE_BOT');
  assert.equal(pauseIntent.minutes, 120);

  const beIntent = parseNaturalLanguageIntent('move nifty sl to breakeven');
  assert.equal(beIntent.type, 'MOVE_BE');
  assert.equal(beIntent.symbolHint, 'NIFTY50');

  const closeIntent = parseNaturalLanguageIntent('close 50% of gold');
  assert.equal(closeIntent.type, 'CLOSE_PARTIAL');
  assert.equal(closeIntent.symbolHint, 'XAU/USD');
  assert.equal(closeIntent.ratio, 0.5);
});

test('Tiered Notifier, Mini App HMAC-SHA256 & PNG Chart Renderer', () => {
  const router = new TieredTelegramRouter({ enabled: true, quietStartIst: '23:00', quietEndIst: '07:00', debugEnabled: false });
  // 02:00 IST (20:30 UTC previous day) -> quiet hours
  const ist2amMs = Date.UTC(2026, 5, 1, 20, 30, 0);
  assert.equal(isWithinIstQuietHours('23:00', '07:00', ist2amMs), true);
  assert.equal(router.shouldDeliver('INFO', 'k1', 60_000, ist2amMs).deliver, false);
  assert.equal(router.shouldDeliver('CRITICAL', 'k2', 60_000, ist2amMs).deliver, true);
  assert.equal(router.shouldDeliver('DEBUG', 'k3', 60_000, ist2amMs).deliver, false);

  // Mini App HMAC-SHA256 verification
  const token = '123456:ABC-DEF_test_token';
  const authDate = Math.floor(Date.now() / 1000);
  const userJson = JSON.stringify({ id: 111222333, username: 'trader' });
  const pairs = [`auth_date=${authDate}`, `user=${userJson}`].sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = crypto.createHmac('sha256', secret).update(pairs).digest('hex');
  const initData = new URLSearchParams({ auth_date: String(authDate), user: userJson, hash }).toString();

  const ok = verifyTelegramWebAppInitData(initData, token);
  assert.equal(ok.valid, true);
  assert.equal(ok.userId, '111222333');

  const bad = verifyTelegramWebAppInitData(initData.replace(hash, '0'.repeat(64)), token);
  assert.equal(bad.valid, false);

  // Pure-TS PNG chart snapshot
  const png = renderCandlesSnapshotPng({
    candles: [
      { timestamp: 1, open: 100, high: 105, low: 98, close: 103, volume: 10 },
      { timestamp: 2, open: 103, high: 107, low: 101, close: 106, volume: 15 }
    ],
    entryPrice: 104,
    stopLoss: 99,
    takeProfit: 112
  });
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});
