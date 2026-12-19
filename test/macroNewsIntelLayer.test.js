const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runPythonQuantBridge } = require('../dist/engine/pythonQuantBridge');
const { MacroIntelBridge } = require('../dist/news/macroIntelBridge');

test('Multi-Agent Macro Intel Replay verifies surprise rate cut, geopolitical supply shock, earnings beat & fallback', async () => {
  const res = await runPythonQuantBridge('macro_news_replay', {}, 35000);
  assert.equal(res.ok, true, `Python bridge failed: ${res.error}`);
  const data = res;
  assert.ok(data && data.scenarios, 'Replay output must contain scenarios');

  // 1. Surprise Rate Cut Scenario
  const rateCut = data.scenarios.surprise_rate_cut.report;
  assert.equal(rateCut.shadow_mode, true);
  assert.equal(rateCut.event_driven_triggered, true);
  assert.equal(rateCut.macro_regime.regime, 'RISK_ON');
  assert.equal(rateCut.macro_regime.central_bank_stance, 'DOVISH');
  // Deduplication & staleness checks: 4 injected -> 1 duplicate removed, 1 stale removed -> 2 kept
  assert.equal(rateCut.ingestion_stats.deduplicated_count, 1);
  assert.equal(rateCut.ingestion_stats.stale_filtered_count, 1);
  const goldCutImpact = rateCut.asset_impacts['XAU/USD'];
  assert.equal(goldCutImpact.direction, 'BULLISH');
  assert.ok(goldCutImpact.conviction >= 0.55);

  // 2. Geopolitical Supply Shock Scenario
  const supplyShock = data.scenarios.geopolitical_supply_shock.report;
  assert.ok(['RISK_OFF', 'HIGH_VOLATILITY'].includes(supplyShock.macro_regime.regime));
  assert.ok(supplyShock.macro_regime.geopolitical_risk_score >= 0.5);
  const goldShock = supplyShock.asset_impacts['XAU/USD'];
  const niftyShock = supplyShock.asset_impacts['NIFTY50'];
  assert.equal(goldShock.direction, 'BULLISH');
  assert.equal(niftyShock.direction, 'BEARISH');
  assert.ok(niftyShock.indirect_macro_links.length > 0, 'Oil shock must map indirectly to NIFTY50');
  // SHADOW_MODE=true must preserve live technical action even when macro opposes!
  const niftyFused = supplyShock.fused_signals['NIFTY50'];
  assert.equal(niftyFused.technical_action, 'BUY');
  assert.equal(niftyFused.fused_action, 'BUY');
  assert.ok(['MACRO_VETO', 'MACRO_CAUTION'].includes(niftyFused.alignment));

  // 3. Earnings Beat Scenario
  const earnings = data.scenarios.earnings_beat.report;
  const bankNifty = earnings.asset_impacts['BANKNIFTY'];
  assert.equal(bankNifty.direction, 'BULLISH');
  assert.equal(bankNifty.time_horizon, 'SCALP_INTRADAY');

  // 4. Persistent Memory resolution & Degraded Fallback checks
  assert.ok(data.memoryVerification.resolved_predictions >= 1);
  assert.equal(data.fallbackVerification.degraded_fallback, true);
  assert.ok(Array.isArray(data.fallbackVerification.degraded_reasons));
  assert.equal(data.fallbackVerification.fused_action_preserved, 'BUY');
});

test('MacroIntelBridge honors SHADOW_MODE=true vs SHADOW_MODE=false and caches cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'macro-bridge-'));
  const prevShadow = process.env.SHADOW_MODE;
  try {
    process.env.SHADOW_MODE = 'true';
    const bridge = new MacroIntelBridge(tmpDir);
    const report = await bridge.fetchReport({
      trackedAssets: ['XAU/USD', 'NIFTY50'],
      technicalSignals: [{ symbol: 'NIFTY50', action: 'BUY', confidence: 70 }],
      currentPrices: { 'XAU/USD': 2690, NIFTY50: 24100 },
      injectedArticles: [
        {
          title: 'BREAKING: Strait of Hormuz tanker strike triggers acute crude oil supply shock',
          summary: 'Crude surges on war blockade; India oil import cost surge weighs on Nifty 50.',
          source: 'Reuters',
          provider: 'test_fixture',
          url: 'https://test.local/oil-shock'
        }
      ],
      forceRefresh: true,
      disableLlm: true,
      includeLiveFeeds: false,
      shadowMode: true
    });

    assert.ok(report);
    assert.equal(report.shadow_mode, true);

    const evalShadow = bridge.evaluateCachedSignal('NIFTY50', 'BUY', 70);
    assert.equal(evalShadow.shadowMode, true);
    assert.equal(evalShadow.action, 'BUY');
    assert.equal(evalShadow.blocked, false);
    assert.ok(evalShadow.shadowNote && evalShadow.shadowNote.includes('SHADOW'));

    // Switching SHADOW_MODE=false applies macro caution/veto to counter-macro trade
    process.env.SHADOW_MODE = 'false';
    const evalLive = bridge.evaluateCachedSignal('NIFTY50', 'BUY', 70);
    assert.equal(evalLive.shadowMode, false);
    assert.ok(evalLive.score < 70 || evalLive.blocked === true);
  } finally {
    if (prevShadow === undefined) delete process.env.SHADOW_MODE;
    else process.env.SHADOW_MODE = prevShadow;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
