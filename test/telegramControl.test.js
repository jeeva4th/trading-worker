const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { TelegramNotifier } = require('../dist/notifications/telegram');
const {
  ConfirmationStore,
  RateLimiter,
  AlertStore,
  validateSetting,
  parseAlertArgs,
  sanitizeForLog,
  chunkText,
  BOT_COMMANDS
} = require('../dist/notifications/telegramControl');
const { PaperTrader } = require('../dist/engine/paperTrader');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aq-tgctl-'));
}

function mockCtx(overrides = {}) {
  const state = {
    running: true,
    paused: false,
    symbol: 'BTC/USDT',
    timeframe: '1h',
    strategyName: 'Test Strategy',
    strategyId: 'ema_vwap_liquidity',
    cashBalance: 9000,
    initialBalance: 10000,
    equity: 10100,
    realizedPnl: 120,
    unrealizedPnl: -20,
    winRate: 55,
    lastPrice: 100000,
    positions: [{
      symbol: 'BTC/USDT', side: 'LONG', entryPrice: 99000, amount: 0.01,
      entryTime: Date.now() - 3600_000, stopLoss: 98000, takeProfit: 101000,
      grade: 'A+', mfeR: 1.5, maeR: -0.4
    }],
    trades: [{
      entryTime: Date.now() - 7200_000, exitTime: Date.now() - 3600_000,
      symbol: 'ETH/USDT', entryPrice: 3000, exitPrice: 3100, amount: 0.1,
      pnl: 9.5, pnlPercent: 3.1, feesPaid: 0.5, type: 'LONG',
      exitReason: 'TP <hit> & done', grade: 'A', rMultiple: 2
    }],
    circuitBreakerTriggered: false,
    watchlist: ['BTC/USDT', 'XAU/USD'],
    settings: { gradeMode: 'a-and-aplus', riskPerTradePercent: 0.5, maxGradeTradesPerDay: 3 },
    logs: [{ timestamp: Date.now(), level: 'INFO', message: 'boot <ok> & ready' }],
    pendingLimitOrders: [],
    priceBySymbol: { 'BTC/USDT': 100000 },
    riskState: {
      dailyPnl: 50, dailyPnlPercent: 0.5, dailyTradesCount: 1,
      consecutiveLosses: 0, portfolioHeatPercent: 0.5, emergencyShutdown: false
    },
    riskConfig: {
      riskPerTradePercent: 0.5, minRiskRewardRatio: 2, maxDailyLossPercent: 2,
      maxDailyTrades: 12, maxConsecutiveLosses: 3, lossCooldownMinutes: 30
    },
    lastMarketRegime: { summary: 'Trend <up>', regime: 'BULL', tradeable: true },
    lastSignal: { type: 'HOLD', reason: 'wait & see', price: 100000 }
  };
  const calls = [];
  const control = {
    health: async () => '🟢 health ok',
    parity: async s => `parity ${s || 'BTC/USDT'} stale:false`,
    feed: async () => 'feed ok',
    logs: n => `logs ${n}`,
    rules: () => 'rules',
    version: () => 'v1.0.0',
    kill: () => { calls.push('kill'); },
    resetBreakers: () => { calls.push('resetBreakers'); },
    flatten: async () => { calls.push('flatten'); return 'Flattened 1/1'; },
    closePosition: async sym => { calls.push(`close:${sym}`); return `Closed ${sym}`; },
    pending: () => 'pending none',
    cancelPending: id => { calls.push(`cancelpending:${id}`); return `Cancelled ${id}`; },
    price: async sym => `price ${sym} 100,000.00`,
    scan: async () => 'scan: BTC A+',
    grade: async sym => `grade ${sym} A+ 6/6`,
    analysis: async sym => `analysis ${sym}`,
    council: async sym => `council ${sym} BUY`,
    watchlist: () => 'watchlist BTC/USDT',
    addWatch: sym => `added ${sym}`,
    removeWatch: sym => `removed ${sym}`,
    expectancy: () => 'expectancy buckets 0',
    shadow: n => `shadow ${n}`,
    backtest: async (sym, tf, strat) => { calls.push(`backtest:${sym}:${tf}:${strat || ''}`); return `Backtest ${sym} PF 1.50 trades 10 DD 3%`; },
    settings: () => 'settings gradeMode=a-and-aplus riskPerTradePercent=0.5',
    validateSetting: (k, v) => validateSetting(k, v, state.settings),
    applySetting: (k, v) => { calls.push(`set:${k}=${v}`); state.settings[k] = v; return `⚙️ ${k} → ${v}`; },
    strategy: () => 'strategies: ema_vwap_liquidity (current)',
    setStrategy: id => { calls.push(`strategy:${id}`); return `strategy set ${id}`; },
    addAlert: (sym, dir, price) => `alert ${sym} ${dir} ${price}`,
    listAlerts: () => 'alerts none',
    deleteAlert: id => `deleted ${id}`
  };
  return {
    calls,
    state,
    ctx: {
      getState: () => state,
      startBot: async () => state,
      pauseBot: () => { calls.push('pause'); state.paused = true; },
      resumeBot: () => { calls.push('resume'); state.paused = false; },
      askChatAgent: async q => ({ reply: `answer: ${q}` }),
      clearChatHistory: () => { calls.push('clear'); },
      getPredictionsSummary: async () => 'predictions (heuristic)',
      getPreMarketSummary: async () => 'premarket',
      control,
      ...overrides
    }
  };
}

function configuredNotifier(dir) {
  const tg = new TelegramNotifier(dir);
  tg.configure({ botToken: '123456:TEST_TOKEN_SECRET', chatId: '111', enabled: true });
  return tg;
}

test('allowlist: unknown chat denied control and sensitive data, authorized works', async () => {
  const dir = tmpDir();
  try {
    const tg = configuredNotifier(dir);
    const { ctx, calls } = mockCtx();
    const denied = await tg.handleIncomingRich('/status', '999', ctx, '999');
    assert.match(denied.text, /Not authorized/);
    assert.doesNotMatch(denied.text, /10100|BTC/);
    const deniedKill = await tg.handleIncomingRich('/kill', '999', ctx, '999');
    assert.match(deniedKill.text, /Not authorized/);
    assert.deepEqual(calls, []);
    const ok = await tg.handleIncomingRich('/status', '111', ctx, '111');
    assert.match(ok.text, /PAPER/);
    assert.ok(ok.replyMarkup, 'status carries menu keyboard');
    // free-text from unknown chat never reaches chat agent
    const deniedChat = await tg.handleIncomingRich('what is my balance?', '999', ctx, '999');
    assert.match(deniedChat.text, /Not authorized/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('confirmation: destructive action needs confirm, token single-use/expiring/wrong-chat safe', async () => {
  const dir = tmpDir();
  try {
    const tg = configuredNotifier(dir);
    const { ctx, calls } = mockCtx();
    const prompt = await tg.handleIncomingRich('/kill', '111', ctx, '111');
    assert.match(prompt.text, /Confirm/);
    assert.match(prompt.text, /run to SL\/TP/);
    assert.deepEqual(calls, [], 'kill must not execute before confirm');
    const token = prompt.text.match(/\/confirm ([a-f0-9]+)/)[1];
    // wrong chat cannot burn or use it
    const wrong = await tg.handleCallbackQuery(`confirm:${token}`, '999', ctx, '999');
    assert.match(wrong.answerText, /Not authorized/);
    assert.deepEqual(calls, []);
    const done = await tg.handleCallbackQuery(`confirm:${token}`, '111', ctx, '111');
    assert.match(done.text, /Kill switch ACTIVE/);
    assert.deepEqual(calls, ['kill']);
    const reuse = await tg.handleCallbackQuery(`confirm:${token}`, '111', ctx, '111');
    assert.match(reuse.text, /invalid, expired, already used/);
    assert.deepEqual(calls, ['kill'], 'single-use');

    // expiry at store level
    const store = new ConfirmationStore();
    const t = store.create('111', { type: 'kill', label: 'x' }, 1000, 1000);
    assert.equal(store.consume(t, '111', 2001), null, 'expired');
    const t2 = store.create('111', { type: 'kill', label: 'x' }, 1000, 1000);
    assert.equal(store.consume(t2, '222', 1500), null, 'wrong chat');
    assert.ok(store.consume(t2, '111', 1500), 'owner token survives wrong-chat attempt');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('settings whitelist, clamps, risk-raising confirm; bad values rejected', async () => {
  const dir = tmpDir();
  try {
    const tg = configuredNotifier(dir);
    const { ctx, calls, state } = mockCtx();
    const bad = await tg.handleIncomingRich('/set liveTrading true', '111', ctx, '111');
    assert.match(bad.text, /⛔/);
    const badEnum = await tg.handleIncomingRich('/set gradeMode yolo', '111', ctx, '111');
    assert.match(badEnum.text, /⛔/);
    const badNum = await tg.handleIncomingRich('/set riskPercent abc', '111', ctx, '111');
    assert.match(badNum.text, /⛔/);
    // lowering risk applies immediately, clamped
    const lower = await tg.handleIncomingRich('/set riskPercent 0.25', '111', ctx, '111');
    assert.match(lower.text, /riskPerTradePercent/);
    assert.equal(state.settings.riskPerTradePercent, 0.25);
    // raising risk requires confirmation, clamped to cap 2
    const raise = await tg.handleIncomingRich('/set riskPercent 99', '111', ctx, '111');
    assert.match(raise.text, /Confirm/);
    assert.equal(state.settings.riskPerTradePercent, 0.25, 'not applied before confirm');
    const token = raise.text.match(/\/confirm ([a-f0-9]+)/)[1];
    await tg.handleIncomingRich(`/confirm ${token}`, '111', ctx, '111');
    assert.equal(state.settings.riskPerTradePercent, 2, 'clamped to existing cap');
    // gradeMode weakening is risk-raising
    const weaken = await tg.handleIncomingRich('/set gradeMode off', '111', ctx, '111');
    assert.match(weaken.text, /Confirm/);
    assert.ok(calls.some(c => c.startsWith('set:riskPerTradePercent')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('command surface: menu/help/status/positions/pnl/price/scan/grade/expectancy/alerts/unknown', async () => {
  const dir = tmpDir();
  const origFetch = global.fetch;
  global.fetch = async () => new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
  try {
    const tg = configuredNotifier(dir);
    const { ctx } = mockCtx();
    for (const cmd of ['/menu', '/help', '/health', '/parity BTC', '/feed', '/logs 5', '/rules', '/version',
      '/positions', '/pnl', '/trades 3', '/balance', '/report daily', '/price BTC', '/scan', '/grade BTC 1h',
      '/analysis BTC 1h', '/council BTC', '/watchlist', '/addwatch ETH/USDT', '/removewatch ETH/USDT',
      '/expectancy', '/shadow 5', '/settings', '/strategy', '/alert BTC above 110000', '/alerts',
      '/delalert abc123', '/pending', '/predict', '/premarket', '/risk']) {
      const reply = await tg.handleCommandRich(cmd, ctx, '111');
      assert.ok(reply.text.length > 3, `${cmd} empty`);
      assert.doesNotMatch(reply.text, /Not authorized|Control surface not attached/, cmd);
    }
    const pos = await tg.handleCommandRich('/positions', ctx, '111');
    assert.match(pos.text, /A\+/);
    assert.match(pos.text, /MFE 1\.50R/);
    const unknown = await tg.handleCommandRich('/frobnicate', ctx, '111');
    assert.match(unknown.text, /Unknown command/);
    assert.ok(unknown.replyMarkup, 'unknown returns menu buttons');
    const closeUnknown = await tg.handleCommandRich('/close', ctx, '111');
    assert.match(closeUnknown.text, /Usage/);
    // HTML escaping of market/user strings
    const trades = await tg.handleCommandRich('/trades', ctx, '111');
    assert.match(trades.text, /&lt;hit&gt; &amp; done/);
    assert.ok(BOT_COMMANDS.length >= 40);
    for (const c of BOT_COMMANDS) assert.match(c.command, /^[a-z0-9_]+$/);
  } finally { global.fetch = origFetch; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('buttons route to same handlers; rate limit; audit log sanitized', async () => {
  const dir = tmpDir();
  try {
    const tg = configuredNotifier(dir);
    const { ctx, calls } = mockCtx();
    const viaButton = await tg.handleCallbackQuery('cmd:/positions', '111', ctx, '111');
    assert.match(viaButton.text, /Active Positions/);
    const pauseBtn = await tg.handleCallbackQuery('cmd:/pause', '111', ctx, '111');
    assert.match(pauseBtn.text, /PAUSED/);
    assert.ok(calls.includes('pause'));

    const limiter = new RateLimiter(3, 60_000);
    assert.equal(limiter.check('a', 1000).allowed, true);
    limiter.check('a', 1001); limiter.check('a', 1002);
    const blocked = limiter.check('a', 1003);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterMs > 0);

    await tg.handleIncomingRich('/set riskPercent 0.5', '111', ctx, '111');
    const audit = fs.readFileSync(path.join(dir, 'telegram_audit.jsonl'), 'utf-8');
    assert.match(audit, /\/positions|cmd/);
    assert.doesNotMatch(audit, /TEST_TOKEN_SECRET/);
    assert.equal(sanitizeForLog('token=123456:TEST_TOKEN_SECRET_VALUE'), 'token=[REDACTED]');
    assert.doesNotMatch(sanitizeForLog('bot123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890/send'), /ABCDEFGHIJKLMNOP/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('alerts parse, persist, fire once; chunking under limit', () => {
  const dir = tmpDir();
  try {
    assert.deepEqual(parseAlertArgs(['BTC', 'above', '100,000']),
      { symbol: 'BTC', direction: 'above', price: 100000 });
    assert.equal(parseAlertArgs(['BTC', 'sideways', '1']).error !== undefined, true);
    assert.equal(parseAlertArgs(['BTC', 'above', '-5']).error !== undefined, true);
    const file = path.join(dir, 'alerts.json');
    const store = new AlertStore(file);
    const a = store.add({ symbol: 'BTC/USDT', direction: 'above', price: 110000, chatId: '111' });
    assert.equal(store.list('111').length, 1);
    assert.equal(store.list('999').length, 0, 'chat-scoped');
    assert.equal(store.checkPrices({ 'BTC/USDT': 109000 }).length, 0);
    const fired = store.checkPrices({ 'BTC/USDT': 110000 });
    assert.equal(fired.length, 1);
    assert.equal(fired[0].id, a.id);
    assert.equal(store.checkPrices({ 'BTC/USDT': 120000 }).length, 0, 'fires once');
    const reloaded = new AlertStore(file);
    assert.equal(reloaded.list('111').length, 0, 'triggered alert persisted as removed');
    const b = reloaded.add({ symbol: 'ETH/USDT', direction: 'below', price: 2000, chatId: '111' });
    assert.equal(reloaded.remove(b.id, '999'), false, 'other chat cannot delete');
    assert.equal(reloaded.remove(b.id, '111'), true);

    const long = Array.from({ length: 200 }, (_, i) => `line ${i} ${'x'.repeat(40)}`).join('\n');
    const chunks = chunkText(long, 3900);
    assert.ok(chunks.length > 1);
    for (const ch of chunks) assert.ok(ch.length <= 3900);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('backtest async with concurrency guard, result delivered via Telegram API mock', async () => {
  const dir = tmpDir();
  const origFetch = global.fetch;
  try {
    const sent = [];
    global.fetch = async (url, init) => {
      if (String(url).includes('/sendMessage')) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    };
    const tg = configuredNotifier(dir);
    let release;
    const gate = new Promise(r => { release = r; });
    const { ctx } = mockCtx();
    ctx.control.backtest = async () => { await gate; return 'Backtest BTC/USDT PF 1.50 trades 10'; };
    const started = await tg.handleIncomingRich('/backtest BTC/USDT 1h', '111', ctx, '111');
    assert.match(started.text, /Backtest started/);
    const busy = await tg.handleIncomingRich('/backtest ETH/USDT 1h', '111', ctx, '111');
    assert.match(busy.text, /already running/);
    release();
    await tg.waitForBacktest();
    assert.ok(sent.some(m => /PF 1\.50/.test(m.text)), 'result sent to chat');
  } finally {
    global.fetch = origFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('paper engine: manual close/flatten/cancel/watchlist/settings patch go through real paths', async () => {
  const dir = tmpDir();
  try {
    const trader = new PaperTrader('binance', dir);
    trader.exchange.fetchFastPrice = async () => 110;
    const unknown = await trader.closePositionManual('BTC/USDT', 'test');
    assert.equal(unknown.ok, false);

    const wl = trader.updateWatchlist('remove', 'XAU/USD');
    assert.equal(wl.ok, true);
    const trader2 = new PaperTrader('binance', dir);
    assert.equal(trader2.getState().watchlist.includes('XAU/USD'), false, 'removal persists, no boot re-union');

    const patched = trader.applySettingsPatch({ riskPerTradePercent: 99, gradeMode: 'aplus-only', bogusKey: 1 });
    assert.equal(patched.settings.riskPerTradePercent, 2, 'clamped');
    assert.equal(patched.settings.gradeMode, 'aplus-only');
    assert.equal(trader.getRiskConfig().riskPerTradePercent, 2, 'risk manager synced');

    const flat = await trader.flattenAll('test');
    assert.equal(flat.ok, true);
    const cancel = trader.cancelPendingLimitOrders('all');
    assert.equal(cancel.ok, true);
    assert.equal(cancel.cancelled, 0);
    assert.deepEqual(trader.getOpenShadows(5), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('phone-test fixes: grade/price default symbol, setstrategy alias, footer, friendly errors, dedup bypass', async () => {
  const dir = tmpDir();
  const origFetch = global.fetch;
  const sent = [];
  global.fetch = async (url, init) => {
    if (String(url).includes('/sendMessage')) {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
  };
  try {
    const tg = configuredNotifier(dir);
    const { ctx, calls } = mockCtx();
    // Menu Grade button emits bare /grade: must grade active symbol, not usage dead-end
    const grade = await tg.handleCallbackQuery('cmd:/grade', '111', ctx, '111');
    assert.match(grade.text, /grade BTC\/USDT/);
    assert.ok(grade.replyMarkup, 'footer keyboard attached');
    const price = await tg.handleIncomingRich('/price', '111', ctx, '111');
    assert.match(price.text, /price BTC\/USDT/);
    assert.ok(price.replyMarkup, 'footer keyboard attached');
    // /setstrategy alias works (strategy list used to instruct a dead command)
    const setStrat = await tg.handleIncomingRich('/setstrategy ema_vwap_liquidity', '111', ctx, '111');
    assert.match(setStrat.text, /strategy set/);
    assert.ok(calls.includes('strategy:ema_vwap_liquidity'));
    // bare /cancelpending lists instead of confirm-all
    const cancelBare = await tg.handleIncomingRich('/cancelpending', '111', ctx, '111');
    assert.match(cancelBare.text, /pending none/);
    assert.doesNotMatch(cancelBare.text, /Confirm:/);
    // invalid report period rejected, not silently all-time
    const badReport = await tg.handleIncomingRich('/report month', '111', ctx, '111');
    assert.match(badReport.text, /Usage:/);
    // unauthorized denial carries no env/config instructions
    const denied = await tg.handleIncomingRich('/status', '999', ctx, '999');
    assert.match(denied.text, /Not authorized/);
    assert.doesNotMatch(denied.text, /TELEGRAM_/);
    // identical direct replies are never deduped away
    await tg.sendRawMessage('same reply', '111', undefined, { bypassDedup: true });
    await tg.sendRawMessage('same reply', '111', undefined, { bypassDedup: true });
    assert.equal(sent.filter(m => m.text === 'same reply').length, 2);
    // friendlyError hides raw TLS/network internals
    const { friendlyError } = require('../dist/notifications/telegramControl');
    assert.equal(
      friendlyError(new Error('402D482E:error:0A00010B:SSL routines:tls_validate_record_header:wrong version number')),
      'feed/network unavailable — try again shortly'
    );
    assert.match(friendlyError(new Error('plain failure')), /plain failure/);
  } finally {
    global.fetch = origFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('phone-test security fixes: enabled gate, fail-closed user, user-bound confirm, token redaction, alert peek, empty watchlist', async () => {
  const dir = tmpDir();
  try {
    const tg = configuredNotifier(dir);
    const { ctx, calls } = mockCtx();
    // enabled=false disables control entirely
    tg.configure({ enabled: false });
    const disabled = await tg.handleIncomingRich('/status', '111', ctx, '111');
    assert.match(disabled.text, /disabled/);
    const disabledSend = await tg.sendRawMessage('hi', '111');
    assert.equal(disabledSend.ok, false);
    tg.configure({ enabled: true });
    // user allowlist set + missing userId fails closed
    process.env.TELEGRAM_ALLOWED_USER_IDS = '111';
    try {
      const noUser = await tg.handleIncomingRich('/status', '111', ctx, undefined);
      assert.match(noUser.text, /Not authorized/);
      const withUser = await tg.handleIncomingRich('/status', '111', ctx, '111');
      assert.match(withUser.text, /PAPER/);
    } finally { delete process.env.TELEGRAM_ALLOWED_USER_IDS; }
    // confirmation bound to issuing user: group member cannot confirm
    const prompt = await tg.handleIncomingRich('/kill', '111', ctx, '111');
    const token = prompt.text.match(/\/confirm ([a-f0-9]+)/)[1];
    const other = await tg.handleCallbackQuery(`confirm:${token}`, '111', ctx, '222');
    assert.match(other.text, /invalid, expired, already used/);
    assert.deepEqual(calls.filter(c => c === 'kill'), []);
    const owner = await tg.handleCallbackQuery(`confirm:${token}`, '111', ctx, '111');
    assert.match(owner.text, /Kill switch ACTIVE/);
    // audit log never contains a live confirm token
    await tg.handleIncomingRich(`/confirm ${token}`, '111', ctx, '111');
    const audit = fs.readFileSync(path.join(dir, 'telegram_audit.jsonl'), 'utf-8');
    assert.doesNotMatch(audit, new RegExp(token));
    // alert peek does not delete; delivery-confirmed removal path
    const store = new AlertStore(path.join(dir, 'a2.json'));
    const a = store.add({ symbol: 'BTC/USDT', direction: 'above', price: 100, chatId: '999' });
    assert.equal(store.peekTriggered({ 'BTC/USDT': 101 }).length, 1);
    assert.equal(store.list('999').length, 1, 'peek keeps alert armed');
    assert.equal(store.remove(a.id, '999'), true);
    // empty watchlist persists across restart (no default resurrection)
    const trader = new PaperTrader('binance', dir);
    for (const sym of [...trader.getState().watchlist]) trader.updateWatchlist('remove', sym);
    assert.deepEqual(trader.getState().watchlist, []);
    const trader2 = new PaperTrader('binance', dir);
    assert.deepEqual(trader2.getState().watchlist, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
