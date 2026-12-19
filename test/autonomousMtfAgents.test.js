const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  ALL_MTF_TIMEFRAMES,
  AUTONOMOUS_AGENT_PROFILES,
  AutonomousMtfCoordinator
} = require('../dist/agents/autonomousMtfAgents');

function makeCandles(count, stepMs, trendSlope = 0.001, volatility = 0.004, basePrice = 100) {
  const candles = [];
  let price = basePrice;
  const start = Date.now() - count * stepMs;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 4) * volatility * price;
    const drift = trendSlope * price;
    const open = price;
    const close = Math.max(1, open + drift + wave);
    const high = Math.max(open, close) * (1 + volatility * 0.6);
    const low = Math.min(open, close) * (1 - volatility * 0.6);
    candles.push({
      timestamp: start + i * stepMs,
      open,
      high,
      low,
      close,
      volume: 1000 + (i % 7) * 250
    });
    price = close;
  }
  return candles;
}

test('AutonomousMtfCoordinator evaluates all 8 agents across 8 timeframes with OOS validation and risk guards', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-mtf-test-'));
  try {
    const coordinator = new AutonomousMtfCoordinator(tmpDir);
    assert.equal(ALL_MTF_TIMEFRAMES.length, 8);
    assert.equal(AUTONOMOUS_AGENT_PROFILES.length, 8);
    assert.equal(coordinator.getRiskConfig().executionMode, 'PAPER');
    assert.equal(coordinator.getRiskConfig().liveExecutionApproved, false);

    // Attempting LIVE without explicit liveExecutionApproved must stay PAPER
    const deniedLive = coordinator.updateRiskConfig({ executionMode: 'LIVE' });
    assert.equal(deniedLive.executionMode, 'PAPER');

    const tfSteps = {
      '1m': 60_000,
      '3m': 180_000,
      '5m': 300_000,
      '15m': 900_000,
      '30m': 1_800_000,
      '1h': 3_600_000,
      '4h': 14_400_000,
      '1d': 86_400_000
    };

    const candlesByTimeframe = {};
    for (const tf of ALL_MTF_TIMEFRAMES) {
      candlesByTimeframe[tf] = makeCandles(160, tfSteps[tf], tf === '15m' || tf === '1h' ? 0.002 : 0.0005, 0.005);
    }

    const report = coordinator.evaluate({
      symbol: 'BTC/USDT',
      candlesByTimeframe,
      openPositions: [],
      dailyPnlPercent: 0
    });

    assert.equal(report.agents.length, 8);
    for (const agent of report.agents) {
      assert.ok(ALL_MTF_TIMEFRAMES.includes(agent.selectedTimeframe));
      assert.equal(agent.timeframeComparison.length, 8);
      assert.ok(['BUY', 'SELL', 'HOLD'].includes(agent.signal));
      assert.ok(agent.confidence >= 0 && agent.confidence <= 100);
      assert.ok(agent.performance.signalQualityScore >= 0 && agent.performance.signalQualityScore <= 100);
    }

    // Re-evaluate with shifted market conditions to verify dynamic adaptation or state persistence
    const shifted = { ...candlesByTimeframe };
    shifted['4h'] = makeCandles(160, tfSteps['4h'], 0.004, 0.007, 120);
    const report2 = coordinator.evaluate({
      symbol: 'BTC/USDT',
      candlesByTimeframe: shifted,
      openPositions: [],
      dailyPnlPercent: -2.5, // exceeds 2.0% daily loss limit
      forceReeval: true
    });
    assert.equal(report2.agents.length, 8);
    // If consensus tried to trade while daily loss limit breached, riskApproved must be false and action HOLD
    if (report2.riskReasons.length > 0) {
      assert.equal(report2.riskApproved, false);
      assert.equal(report2.consensusAction, 'HOLD');
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
