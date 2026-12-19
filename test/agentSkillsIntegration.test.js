const test = require('node:test');
const assert = require('node:assert/strict');
const { AgentSkillRegistry } = require('../dist/agents/skillRegistry');
const { MultiAgentTradingCouncil } = require('../dist/agents/tradingCouncil');
const { PatternAnalyzer } = require('../dist/analyst/patternAnalyzer');

function generateSyntheticCandles(count = 120, startPrice = 2000) {
  const candles = [];
  let price = startPrice;
  const startTs = Date.now() - count * 15 * 60 * 1000;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 6) * 12 + i * 0.45;
    const open = price;
    const close = startPrice + wave;
    const high = Math.max(open, close) + 5;
    const low = Math.min(open, close) - 5;
    candles.push({
      timestamp: startTs + i * 15 * 60 * 1000,
      open,
      high,
      low,
      close,
      volume: 1200 + (i % 7) * 180
    });
    price = close;
  }
  return candles;
}

test('AgentSkillRegistry discovers installed market and pattern analysis skills', () => {
  const skills = AgentSkillRegistry.getAllSkills();
  const names = new Set(skills.map(s => s.name));

  const requiredNewSkills = [
    'technical-analyst',
    'market-breadth-analyzer',
    'uptrend-analyzer',
    'market-top-detector',
    'breadth-chart-analyst',
    'candlestick',
    'smc',
    'channel-trading',
    'cup-and-handle',
    'double-top-bottom',
    'flag-pennant',
    'head-and-shoulders',
    'triangle-patterns',
    'wedge-patterns'
  ];

  for (const name of requiredNewSkills) {
    assert.ok(names.has(name), `Expected skill "${name}" to be installed and loaded`);
  }

  const techSkills = AgentSkillRegistry.getSkillNamesForAgent('Technical Analyst');
  assert.ok(techSkills.includes('technical-analyst'));
  assert.ok(techSkills.includes('channel-trading'));

  const paSkills = AgentSkillRegistry.getSkillNamesForAgent('Price Action Specialist');
  assert.ok(paSkills.includes('candlestick'));
  assert.ok(paSkills.includes('smc'));

  const promptCtx = AgentSkillRegistry.buildSkillPromptContext('analyze candlestick patterns and smc fvg');
  assert.ok(promptCtx.includes('SKILL:'), 'Expected formatted skill prompt context');
});

test('PatternAnalyzer executes installed pattern and market health skills', () => {
  const candles = generateSyntheticCandles(120, 2300);
  const report = PatternAnalyzer.analyze(candles, 'XAU/USD', '15m');

  assert.equal(report.symbol, 'XAU/USD');
  assert.ok(Array.isArray(report.appliedSkills) && report.appliedSkills.length >= 3);
  assert.ok(report.appliedSkills.includes('technical-analyst'));
  assert.ok(report.appliedSkills.includes('candlestick'));
  assert.ok(report.appliedSkills.includes('smc'));
  assert.equal(typeof report.candlestickCompositeScore, 'number');
  assert.ok(report.marketHealthSignals);
  assert.ok(['BULLISH', 'BEARISH', 'MIXED'].includes(report.marketHealthSignals.maAlignment));
});

test('MultiAgentTradingCouncil equips council agents with installed skills', () => {
  const candles = generateSyntheticCandles(120, 2300);
  const council = new MultiAgentTradingCouncil();
  const decision = council.evaluate(candles, 'XAU/USD', null, null, false);

  assert.ok(Array.isArray(decision.activeSkills) && decision.activeSkills.length >= 10);
  assert.ok(decision.patternReport);

  const techVote = decision.votes.find(v => v.agent === 'Technical Analyst');
  assert.ok(techVote && Array.isArray(techVote.skillsUsed));
  assert.ok(techVote.skillsUsed.includes('technical-analyst'));

  const paVote = decision.votes.find(v => v.agent === 'Price Action Specialist');
  assert.ok(paVote && Array.isArray(paVote.skillsUsed));
  assert.ok(paVote.skillsUsed.includes('candlestick'));
});
