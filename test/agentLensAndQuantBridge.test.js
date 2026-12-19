const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAgentLensPacket, parseAgentLensWebhook } = require('../dist/intelligence/agentLens');
const { runBullBearDebate } = require('../dist/agents/bullBearDebate');
const { runPythonQuantBridge } = require('../dist/engine/pythonQuantBridge');

function makeCandles(count = 80, trend = 1) {
  const candles = [];
  let price = 100;
  const start = Date.UTC(2026, 0, 1);
  for (let i = 0; i < count; i++) {
    const delta = trend * 0.35 + Math.sin(i * 0.4) * 0.25;
    const open = price;
    const close = price + delta;
    const high = Math.max(open, close) + 0.4;
    const low = Math.min(open, close) - 0.35;
    candles.push({
      timestamp: start + i * 3600 * 1000,
      open,
      high,
      low,
      close,
      volume: 1000 + (i % 7) * 150
    });
    price = close;
  }
  return candles;
}

test('AI Agent Lens generates valid ai-agent-lens/v1 packet and parses webhook', () => {
  const candles = makeCandles(80, 1);
  const packet = buildAgentLensPacket(candles, 'BTC/USDT', '1h', 65);
  assert.equal(packet.schema, 'ai-agent-lens/v1');
  assert.equal(packet.symbol, 'BTC/USDT');
  assert.ok(packet.state_code.startsWith('LENS|BTC/USDT|1h|'));
  assert.equal(packet.recent_candles.length, 5);
  assert.ok(packet.scores.long >= 0 && packet.scores.long <= 100);

  const parsed = parseAgentLensWebhook(packet);
  assert.equal(parsed.symbol, 'BTC/USDT');
  assert.ok(['BUY', 'SELL', 'CLOSE', 'ANALYZE'].includes(parsed.action));
});

test('Bull vs Bear Debate produces structured multi-persona synthesis', () => {
  const candles = makeCandles(80, 1);
  const debate = runBullBearDebate(candles, 'XAU/USD', '1h');
  assert.equal(debate.symbol, 'XAU/USD');
  assert.equal(debate.personaVotes.length, 5);
  assert.ok(['BULLISH', 'BEARISH', 'NEUTRAL'].includes(debate.verdict));
  assert.ok(typeof debate.netConviction === 'number');
});

test('Python Quant Bridge reports 20 cloned repos and runs Robustness Gate + DSR', async () => {
  const status = await runPythonQuantBridge('repo_status', {});
  assert.equal(status.ok, true);
  assert.equal(status.clonedCount, 20);
  assert.equal(status.packages.quantstats, true);
  assert.equal(status.packages.edgar, true);
  assert.equal(status.packages.hyperliquid, true);
  assert.equal(status.packages.backtesting, true);

  const returns = Array.from({ length: 60 }, (_, i) => (i % 3 === 0 ? -0.002 : 0.0045));
  const gate = await runPythonQuantBridge('robustness_gate', { returns });
  assert.equal(gate.ok, true);
  assert.ok(typeof gate.metrics.sharpe === 'number');
  assert.ok(typeof gate.metrics.deflatedSharpe === 'number');
  assert.ok(typeof gate.metrics.walkForwardPositive === 'number');
});
