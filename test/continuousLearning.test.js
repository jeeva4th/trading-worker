const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { AgentMemoryStore } = require('../dist/learning/agentMemory');
const { PostTradeAnalyzer } = require('../dist/learning/postTradeAnalyzer');
const { ChampionChallengerOptimizer } = require('../dist/learning/optimizer');
const { ContinuousLearningCoordinator } = require('../dist/learning/learningCoordinator');
const { DEFAULT_STRATEGY_SETTINGS } = require('../dist/types');

function makeCandles(count, startPrice = 100, drift = 0.15) {
  const out = [];
  let p = startPrice;
  const st = Date.UTC(2026, 0, 5, 0, 0, 0);
  for (let i = 0; i < count; i++) {
    const o = p;
    const c = Math.max(1, o + drift + Math.sin(i * 0.4) * 0.45);
    const h = Math.max(o, c) + 0.35;
    const l = Math.min(o, c) - 0.35;
    out.push({ timestamp: st + i * 3600_000, open: o, high: h, low: l, close: c, volume: 1000 * (0.8 + (i % 5) * 0.15) });
    p = c;
  }
  return out;
}

test('AgentMemoryStore persists across restarts and computes rolling 20/50 windows & calibration', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-learn-mem-'));
  const mem1 = new AgentMemoryStore(dir, DEFAULT_STRATEGY_SETTINGS);

  const sampleVotes = [
    { agent: 'Market Structure Analyst', role: 'Structure', vote: 'BUY', confidence: 82, weight: 0.25, reason: 'BOS_BULL' },
    { agent: 'Liquidity Intelligence', role: 'Liquidity', vote: 'BUY', confidence: 78, weight: 0.2, reason: 'SSL Sweep' },
    { agent: 'Technical Analyst', role: 'Technical', vote: 'BUY', confidence: 72, weight: 0.22, reason: 'EMA/VWAP' },
    { agent: 'Price Action Specialist', role: 'PA', vote: 'BUY', confidence: 80, weight: 0.22, reason: 'Pinbar' },
    { agent: 'Risk Management Specialist', role: 'Risk', vote: 'BUY', confidence: 85, weight: 0.15, reason: 'Approved' },
    { agent: 'Strategy Director', role: 'Director', vote: 'BUY', confidence: 81, weight: 0.15, reason: 'BUY' }
  ];

  for (let i = 0; i < 25; i++) {
    mem1.recordAgentVotesForTrade({
      tradeId: `trd_${i}`,
      timestamp: Date.now() + i * 1000,
      symbol: 'XAU/USD',
      regime: 'STRONG_BULL_TREND',
      volatilityState: 'NORMAL',
      tradeSide: 'LONG',
      votes: sampleVotes,
      outcome: i % 3 === 0 ? 'LOSS' : 'WIN',
      pnl: i % 3 === 0 ? -25 : 55,
      rMultiple: i % 3 === 0 ? -1.0 : 2.2,
      mistakeClass: i % 3 === 0 ? 'NORMAL_STATISTICAL_VARIANCE' : 'NONE',
      patternTag: 'STRONG_BULL_TREND:LONG'
    });
  }

  // Reload from disk in a fresh instance
  const mem2 = new AgentMemoryStore(dir, DEFAULT_STRATEGY_SETTINGS);
  assert.equal(mem2.getState().totalTradesObserved, 25);
  const profiles = mem2.computeAgentProfiles();
  assert.equal(profiles.length, 6);
  const director = profiles.find(p => p.agent === 'Strategy Director');
  assert.ok(director);
  assert.ok(director.rolling.w20 !== null);
  assert.equal(director.rolling.w50, null); // Only 25 trades, so w50 must be null
  assert.ok(director.netPnlContribution > 0);
});

test('PostTradeAnalyzer classifies sideways whipsaws, coordination gaps, and winning patterns', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-learn-post-'));
  const mem = new AgentMemoryStore(dir, DEFAULT_STRATEGY_SETTINGS);

  const sidewaysLoss = PostTradeAnalyzer.analyzeAndRecord(mem, {
    id: 't_loss_1',
    entryTime: 1000,
    exitTime: 2000,
    symbol: 'BTC/USDT',
    entryPrice: 100,
    exitPrice: 98,
    amount: 1,
    pnl: -2,
    pnlPercent: -2,
    type: 'LONG',
    exitReason: 'Stop Loss Hit',
    regime: 'SIDEWAYS',
    rMultiple: -1.0
  }, [
    { agent: 'Technical Analyst', role: 'Tech', vote: 'BUY', confidence: 70, weight: 0.22, reason: 'EMA' }
  ]);
  assert.equal(sidewaysLoss.mistakeClass, 'SIDEWAYS_TECHNICAL_WHIPSAW');
  assert.ok(sidewaysLoss.collaborativeFindings.length > 0);

  const winRes = PostTradeAnalyzer.analyzeAndRecord(mem, {
    id: 't_win_1',
    entryTime: 3000,
    exitTime: 4000,
    symbol: 'XAU/USD',
    entryPrice: 2500,
    exitPrice: 2550,
    amount: 1,
    pnl: 50,
    pnlPercent: 2,
    type: 'LONG',
    exitReason: 'Take Profit Hit',
    regime: 'STRONG_BULL_TREND',
    rMultiple: 2.2
  }, [
    { agent: 'Market Structure Analyst', role: 'Struct', vote: 'BUY', confidence: 86, weight: 0.25, reason: 'BOS_BULL' },
    { agent: 'Liquidity Intelligence', role: 'Liq', vote: 'BUY', confidence: 82, weight: 0.2, reason: 'SSL Sweep' }
  ]);
  assert.equal(winRes.outcome, 'WIN');
  assert.ok(mem.getState().discoveredPatterns.length >= 1);
});

test('ChampionChallengerOptimizer evaluates OOS, gates deployment, and supports manual approval + rollback', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-learn-opt-'));
  const coord = new ContinuousLearningCoordinator(dir, DEFAULT_STRATEGY_SETTINGS);
  const candles = makeCandles(300, 100, 0.2);

  const res = coord.runExperiment(candles, 'BTC/USDT', DEFAULT_STRATEGY_SETTINGS, 'MANUAL');
  assert.ok(res.experiment.experimentId);
  assert.equal(res.experiment.promoted, false); // Never auto-promotes

  const state = coord.getLearningCenterState();
  assert.ok(state.latestChallenger !== null);
  const chalId = state.latestChallenger.versionId;

  const approved = coord.approveChallenger(chalId);
  assert.equal(approved.ok, true);
  assert.equal(coord.getLearningCenterState().champion.versionId, chalId);

  const rolledBack = coord.rollbackToVersion('v1.0.0-champion');
  assert.equal(rolledBack.ok, true);
  assert.equal(coord.getLearningCenterState().champion.versionId, 'v1.0.0-champion');
});

test('ContinuousLearningCoordinator triggers 20-trade scheduled review cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-learn-sched-'));
  const coord = new ContinuousLearningCoordinator(dir, DEFAULT_STRATEGY_SETTINGS);

  for (let i = 1; i <= 20; i++) {
    coord.onTradeClosed({
      id: `trd_${i}`,
      entryTime: i * 1000,
      exitTime: i * 1000 + 500,
      symbol: 'XAU/USD',
      entryPrice: 2500,
      exitPrice: 2520,
      amount: 1,
      pnl: 20,
      pnlPercent: 0.8,
      type: 'LONG',
      exitReason: 'Take Profit Hit',
      regime: 'STRONG_BULL_TREND',
      rMultiple: 1.5
    }, [
      { agent: 'Strategy Director', role: 'Director', vote: 'BUY', confidence: 80, weight: 0.15, reason: 'BUY' }
    ]);
  }

  const st = coord.getLearningCenterState();
  assert.equal(st.totalTradesObserved, 20);
  assert.ok(st.auditLog.some(a => a.event === 'SCHEDULE_20'));
});
