const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runPythonQuantBridge } = require('../dist/engine/pythonQuantBridge');

test('All 5 upstream trading repos & isolated LightGBM ML venv are installed under integrations/', () => {
  const root = path.resolve(__dirname, '..');
  for (const name of ['TradingAgents', 'OpenBB', 'ai-hedge-fund', 'freqtrade', 'qlib']) {
    const dir = path.join(root, 'integrations', 'external_repos', name);
    assert.equal(fs.existsSync(dir), true, `Missing external repo: ${name}`);
  }
  const mlPy = path.join(root, 'integrations', '.venvs', 'qlib_ml', 'Scripts', 'python.exe');
  assert.equal(fs.existsSync(mlPy), true, 'Missing isolated LightGBM python venv');
});

test('5-Repo SuperBrain passes Gate 1 Lookahead Audit, Gate 2 Walk-Forward Backtest & Gate 3 Shadow Mode via bridge', async () => {
  const res = await runPythonQuantBridge('superbrain_validate', { symbol: 'XAU/USD', offline: true }, 45000);
  assert.equal(res.ok, true, `superbrain_validate failed: ${res.error}`);

  // Gate 1: Zero lookahead drift across truncated future horizons
  assert.equal(res.gate1_lookahead_audit.passed, true, 'Lookahead bias audit failed');
  assert.ok(res.gate1_lookahead_audit.max_drift <= 1e-7);

  // Gate 2: Walk-forward comparison contains realistic costed metrics for both
  const comp = res.gate2_walkforward_comparison;
  assert.ok(comp.old_baseline && typeof comp.old_baseline.sharpe_ratio === 'number');
  assert.ok(comp.superbrain_5repo_ensemble && typeof comp.superbrain_5repo_ensemble.sharpe_ratio === 'number');

  // Gate 3: Shadow Mode preserves live HOLD and uses isolated LightGBM backend
  const g3 = res.gate3_shadow_mode_live_check;
  assert.equal(g3.shadow_mode, true);
  assert.equal(g3.live_action, 'HOLD');
  assert.equal(g3.qlib_backend, 'qlib_alpha158_lightgbm_isolated');
  assert.equal(g3.repos_verified.OpenBB, true);
  assert.equal(g3.repos_verified.Qlib, true);
  assert.equal(g3.repos_verified.TradingAgents, true);
  assert.equal(g3.repos_verified.ai_hedge_fund, true);
  assert.equal(g3.repos_verified.freqtrade, true);
});
