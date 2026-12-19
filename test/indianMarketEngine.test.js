const test = require('node:test');
const assert = require('node:assert/strict');

const {
  getIndexCatalog,
  getNifty50Constituents,
  getBankingConstituents,
  mergeDynamicNseIndices,
  updateConstituentWeightsFromNse,
  computeBlackScholesGreeks,
  indianDataService,
  indiaStore,
  indianMonitor
} = require('../dist/india');

test('Indian Index Catalog includes Broad, Sectoral, Thematic, Volatility, and BSE indices', () => {
  const catalog = getIndexCatalog();
  assert.ok(catalog.length >= 45, `Expected >=45 indices, got ${catalog.length}`);
  assert.ok(catalog.some(i => i.id === 'NIFTY50' && i.exchange === 'NSE'));
  assert.ok(catalog.some(i => i.id === 'SENSEX' && i.exchange === 'BSE'));
  assert.ok(catalog.some(i => i.id === 'BANKNIFTY' && i.category === 'SECTORAL'));
  assert.ok(catalog.some(i => i.id === 'NIFTYDEFENCE' && i.category === 'THEMATIC'));
  assert.ok(catalog.some(i => i.id === 'INDIAVIX' && i.category === 'VOLATILITY'));
});

test('NIFTY 50 and Banking constituent catalogs are populated with valid weights', () => {
  const nifty50 = getNifty50Constituents();
  const banks = getBankingConstituents();
  assert.ok(nifty50.length >= 45, `Expected >=45 NIFTY 50 constituents, got ${nifty50.length}`);
  assert.ok(banks.length >= 12, `Expected >=12 Indian banks, got ${banks.length}`);
  const totalWeight = nifty50.reduce((s, c) => s + c.niftyWeight, 0);
  assert.ok(totalWeight > 90 && totalWeight <= 105, `Unexpected NIFTY 50 weight sum: ${totalWeight}`);
});

test('Dynamic NSE catalog merge and constituent weight update work cleanly', () => {
  mergeDynamicNseIndices([{ index: 'NIFTY TEST DYNAMIC', key: 'THEMATIC' }]);
  const found = getIndexCatalog().find(i => i.name === 'NIFTY TEST DYNAMIC');
  assert.ok(found, 'Expected dynamically merged index to appear in catalog');

  updateConstituentWeightsFromNse('NIFTY50', [
    { symbol: 'HDFCBANK', ffmc: 600 },
    { symbol: 'RELIANCE', ffmc: 400 }
  ]);
  const hdfc = getNifty50Constituents().find(c => c.symbol === 'HDFCBANK');
  assert.equal(hdfc.niftyWeight, 60);
});

test('Black-Scholes Greeks calculator produces accurate Call/Put Delta, Gamma, Theta, Vega', () => {
  const call = computeBlackScholesGreeks(24000, 24000, 7 / 365, 14, true);
  const put = computeBlackScholesGreeks(24000, 24000, 7 / 365, 14, false);
  assert.ok(call && put);
  assert.ok(call.delta > 0.45 && call.delta < 0.6, `Unexpected ATM call delta: ${call.delta}`);
  assert.ok(put.delta < -0.4 && put.delta > -0.55, `Unexpected ATM put delta: ${put.delta}`);
  assert.ok(call.gamma > 0 && call.vega > 0 && call.theta < 0);
});

test('Data attribution marks unavailable feeds as stale with 0 confidence', () => {
  const unavail = indianDataService.buildAttribution('UNAVAILABLE', 'UNAVAILABLE', undefined, 0);
  assert.equal(unavail.isStale, true);
  assert.equal(unavail.confidence, 0);

  const ok = indianDataService.buildAttribution('NSE_OFFICIAL', 'REALTIME', Date.now(), 95);
  assert.equal(ok.isStale, false);
  assert.equal(ok.confidence, 95);
});

test('Autonomous monitor thresholds and watchlist persistence work cleanly', () => {
  const updated = indianMonitor.updateThresholds({ vixSpikeLevel: 22.5, rvolExpansion: 2.1 });
  assert.equal(updated.vixSpikeLevel, 22.5);
  assert.equal(updated.rvolExpansion, 2.1);

  const saved = indiaStore.saveWatchlist(['NIFTY50', 'HDFCBANK', 'hdfcbank', 'RELIANCE']);
  assert.deepEqual(saved, ['NIFTY50', 'HDFCBANK', 'RELIANCE']);
});
