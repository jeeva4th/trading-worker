const state = {
  symbol: 'XAU/USD',
  timeframe: '1h',
  strategy: 'multi_agent_council',
  activeView: 'terminal',
  tvWidgetInitializedFor: null,
  streamEnabled: true,
  lastTickPrice: null,
  lastCandleTimeSec: null,
  tickSeq: 0,
  activePosition: null,
  lastDiagnostics: null,
  lastSignal: null,
  scannerMarket: 'all',
  lastTradeHistoryData: null,
  lastRenderedTradeCount: -1
};
window.state = state;

const UI_SESSION_KEY = 'aetherquant_ui_session_v1';

function fmtTradeTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function fmtTradeDuration(entryTs, exitTs) {
  if (!entryTs || !exitTs) return '—';
  const sec = Math.max(0, Math.round((exitTs - entryTs) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

const STUDIO_FIELD_IDS = [
  'set-fast-ema', 'set-slow-ema', 'set-macro-ema', 'set-lookback', 'set-wick',
  'set-risk', 'set-rr', 'set-max-daily-loss', 'set-max-daily-trades', 'set-max-consec-loss', 'set-min-confidence',
  'set-capital', 'set-fee-bps', 'set-slippage-bps',
  'set-tp-pct', 'set-sl-pct', 'set-rsi-period', 'set-adx-period',
  'set-bb-period', 'set-bb-std', 'set-st-mult', 'set-trail-mult'
];

const ORDER_INPUT_IDS = ['order-tp-price', 'order-tp-pct', 'order-sl-price', 'order-sl-pct', 'dex-mint-input', 'news-custom-headline', 'tv-url-input'];
const TOGGLE_IDS = ['toggle-emas', 'toggle-vwap', 'toggle-bb', 'toggle-supertrend', 'toggle-liquidity', 'set-trailing'];

function saveUiSession() {
  try {
    const inputs = {};
    for (const id of [...STUDIO_FIELD_IDS, ...ORDER_INPUT_IDS]) {
      const el = document.getElementById(id);
      if (el) inputs[id] = el.value;
    }
    const toggles = {};
    for (const id of TOGGLE_IDS) {
      const el = document.getElementById(id);
      if (el) toggles[id] = Boolean(el.checked);
    }
    const collapsedIds = [];
    document.querySelectorAll('[data-collapse-id].is-collapsed').forEach(el => {
      if (el.dataset.collapseId) collapsedIds.push(el.dataset.collapseId);
    });
    if (document.getElementById('kpi-ribbon')?.classList.contains('is-collapsed')) {
      collapsedIds.push('kpi-ribbon');
    }
    const payload = {
      symbol: state.symbol,
      timeframe: state.timeframe,
      strategy: state.strategy,
      activeView: state.activeView,
      scannerMarket: state.scannerMarket,
      streamEnabled: state.streamEnabled,
      oscMode: document.getElementById('osc-mode-select')?.value || 'rsi_adx',
      inputs,
      toggles,
      collapsedIds
    };
    localStorage.setItem(UI_SESSION_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode issues
  }
}

function applySettingsObjectToUI(s) {
  if (!s) return;
  const map = {
    'set-fast-ema': s.fastEmaPeriod,
    'set-slow-ema': s.slowEmaPeriod,
    'set-macro-ema': s.macroEmaPeriod,
    'set-lookback': s.liquidityLookback,
    'set-wick': s.minWickRatio,
    'set-risk': s.riskPerTradePercent,
    'set-rr': s.riskRewardRatio,
    'set-max-daily-loss': s.maxDailyLossPercent,
    'set-max-daily-trades': s.maxDailyTrades,
    'set-max-consec-loss': s.maxConsecutiveLosses,
    'set-min-confidence': s.minSetupConfidence,
    'set-capital': s.initialBalance,
    'set-fee-bps': s.feeBps,
    'set-slippage-bps': s.slippageBps,
    'set-tp-pct': s.tpPercent,
    'set-sl-pct': s.slPercent,
    'set-rsi-period': s.rsiPeriod,
    'set-adx-period': s.adxPeriod,
    'set-bb-period': s.bbPeriod,
    'set-bb-std': s.bbStdDev,
    'set-st-mult': s.supertrendMultiplier,
    'set-trail-mult': s.trailingStopAtrMult
  };
  for (const [id, val] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (el && val !== undefined && val !== null) el.value = val;
  }
  const trEl = document.getElementById('set-trailing');
  if (trEl && typeof s.useTrailingStop === 'boolean') trEl.checked = s.useTrailingStop;
}

function syncAllUISelectors() {
  syncAssetPills();
  document.querySelectorAll('#timeframe-pills .seg-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.tf === state.timeframe);
  });
  const stratEl = document.getElementById('strategy-select');
  if (stratEl && state.strategy) stratEl.value = state.strategy;
  document.querySelectorAll('#scanner-market-pills .seg-btn').forEach(b => {
    b.classList.toggle('active', (b.dataset.mkt || 'all') === state.scannerMarket);
  });
}

function restoreUiSession() {
  try {
    const raw = localStorage.getItem(UI_SESSION_KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw);
    if (saved.symbol) state.symbol = saved.symbol;
    if (saved.timeframe) state.timeframe = saved.timeframe;
    if (saved.strategy) state.strategy = saved.strategy;
    if (saved.activeView) state.activeView = saved.activeView;
    if (saved.scannerMarket) state.scannerMarket = saved.scannerMarket;
    if (typeof saved.streamEnabled === 'boolean') state.streamEnabled = saved.streamEnabled;

    const oscEl = document.getElementById('osc-mode-select');
    if (oscEl && saved.oscMode) oscEl.value = saved.oscMode;

    if (saved.inputs) {
      for (const [id, val] of Object.entries(saved.inputs)) {
        const el = document.getElementById(id);
        if (el && val !== undefined && val !== null) el.value = val;
      }
    }
    if (saved.toggles) {
      for (const [id, val] of Object.entries(saved.toggles)) {
        const el = document.getElementById(id);
        if (el && typeof val === 'boolean') el.checked = val;
      }
    }
    if (Array.isArray(saved.collapsedIds)) {
      applyCollapsedIds(saved.collapsedIds);
    }
    return true;
  } catch {
    return false;
  }
}

function applyCollapsedIds(collapsedIds) {
  const set = new Set(collapsedIds || []);
  document.querySelectorAll('[data-collapse-id]').forEach(el => {
    const id = el.dataset.collapseId;
    const collapsed = set.has(id);
    el.classList.toggle('is-collapsed', collapsed);
    const btn = document.querySelector(`[data-collapse-target="${id}"]`);
    if (btn) btn.textContent = collapsed ? '▸' : '▾';
  });
  const kpiEl = document.getElementById('kpi-ribbon');
  const kpiBtn = document.getElementById('btn-toggle-kpi');
  if (kpiEl) {
    const kpiCollapsed = set.has('kpi-ribbon');
    kpiEl.classList.toggle('is-collapsed', kpiCollapsed);
    if (kpiBtn) kpiBtn.textContent = kpiCollapsed ? '▸ KPIs' : '▾ KPIs';
  }
}

let liveStreamTimer = null;
let liveTickInFlight = false;

let mainChart = null;
let candleSeries = null;
let volumeSeries = null;
let emaFastSeries = null;
let emaSlowSeries = null;
let emaMacroSeries = null;
let vwapSeries = null;
let vwapUpperSeries = null;
let vwapLowerSeries = null;
let bbUpperSeries = null;
let bbMiddleSeries = null;
let bbLowerSeries = null;
let supertrendSeries = null;

let oscillatorChart = null;
let rsiSeries = null;
let adxSeries = null;
let macdLineSeries = null;
let macdSignalSeries = null;
let macdHistSeries = null;

let equityChart = null;
let equitySeries = null;
let drawdownSeries = null;

let dynamicPriceLines = [];

function showToast(message) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function getSettingsFromUI() {
  return {
    fastEmaPeriod: Number(document.getElementById('set-fast-ema').value || 9),
    slowEmaPeriod: Number(document.getElementById('set-slow-ema').value || 21),
    macroEmaPeriod: Number(document.getElementById('set-macro-ema').value || 200),
    liquidityLookback: Number(document.getElementById('set-lookback').value || 20),
    minWickRatio: Number(document.getElementById('set-wick').value || 0.35),
    riskPerTradePercent: Number(document.getElementById('set-risk').value || 0.5),
    riskRewardRatio: Number(document.getElementById('set-rr').value || 2.5),
    maxDailyLossPercent: Number(document.getElementById('set-max-daily-loss')?.value ?? 2.0),
    maxDailyTrades: Number(document.getElementById('set-max-daily-trades')?.value ?? 1000),
    maxConsecutiveLosses: Number(document.getElementById('set-max-consec-loss')?.value ?? 3),
    minSetupConfidence: Number(document.getElementById('set-min-confidence')?.value ?? 65),
    initialBalance: Number(document.getElementById('set-capital').value || 10000),
    feeBps: Number(document.getElementById('set-fee-bps')?.value ?? 4),
    slippageBps: Number(document.getElementById('set-slippage-bps')?.value ?? 2),
    tpPercent: Number(document.getElementById('set-tp-pct')?.value ?? 0),
    slPercent: Number(document.getElementById('set-sl-pct')?.value ?? 0),
    rsiPeriod: Number(document.getElementById('set-rsi-period')?.value ?? 14),
    adxPeriod: Number(document.getElementById('set-adx-period')?.value ?? 14),
    bbPeriod: Number(document.getElementById('set-bb-period')?.value ?? 20),
    bbStdDev: Number(document.getElementById('set-bb-std')?.value ?? 2),
    supertrendMultiplier: Number(document.getElementById('set-st-mult')?.value ?? 3),
    trailingStopAtrMult: Number(document.getElementById('set-trail-mult')?.value ?? 1.8),
    useTrailingStop: document.getElementById('set-trailing').checked
  };
}

function applyPreset(name) {
  const presets = {
    conservative: { fast: 12, slow: 26, macro: 200, lookback: 30, wick: 0.45, risk: 0.5, rr: 3.0, fee: 4, slip: 2, trailing: true, maxTrades: 15, minConf: 70 },
    balanced: { fast: 9, slow: 21, macro: 200, lookback: 20, wick: 0.35, risk: 0.5, rr: 2.5, fee: 4, slip: 2, trailing: true, maxTrades: 30, minConf: 60 },
    intraday: { fast: 9, slow: 21, macro: 200, lookback: 16, wick: 0.30, risk: 0.6, rr: 2.0, fee: 4, slip: 2, trailing: true, maxTrades: 50, minConf: 55 },
    aggressive: { fast: 5, slow: 13, macro: 100, lookback: 12, wick: 0.25, risk: 1.0, rr: 2.0, fee: 4, slip: 3, trailing: true, maxTrades: 80, minConf: 50 }
  };
  const p = presets[name] || presets.balanced;
  document.getElementById('set-fast-ema').value = p.fast;
  document.getElementById('set-slow-ema').value = p.slow;
  document.getElementById('set-macro-ema').value = p.macro;
  document.getElementById('set-lookback').value = p.lookback;
  document.getElementById('set-wick').value = p.wick;
  document.getElementById('set-risk').value = p.risk;
  document.getElementById('set-rr').value = p.rr;
  if (document.getElementById('set-max-daily-trades')) document.getElementById('set-max-daily-trades').value = p.maxTrades;
  if (document.getElementById('set-min-confidence')) document.getElementById('set-min-confidence').value = p.minConf;
  if (document.getElementById('set-fee-bps')) document.getElementById('set-fee-bps').value = p.fee;
  if (document.getElementById('set-slippage-bps')) document.getElementById('set-slippage-bps').value = p.slip;
  document.getElementById('set-trailing').checked = p.trailing;
  saveUiSession();
}

function formatIstChartTime(time, includeDate = true) {
  const sec = typeof time === 'number'
    ? time
    : (time && typeof time === 'object' && 'year' in time
        ? Date.UTC(time.year, (time.month || 1) - 1, time.day || 1) / 1000
        : 0);
  if (!sec) return '';
  const d = new Date(sec * 1000);
  if (includeDate) {
    return d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }) + ' IST';
  }
  return d.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

function initCharts() {
  const chartOpts = {
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#8b9bb4', fontFamily: 'Inter, sans-serif' },
    grid: { vertLines: { color: 'rgba(255,255,255,0.04)' }, horzLines: { color: 'rgba(255,255,255,0.04)' } },
    rightPriceScale: { borderColor: 'rgba(255,255,255,0.08)' },
    localization: {
      locale: 'en-IN',
      timeFormatter: (time) => formatIstChartTime(time, true)
    },
    timeScale: {
      borderColor: 'rgba(255,255,255,0.08)',
      timeVisible: true,
      secondsVisible: false,
      barSpacing: 16,
      minBarSpacing: 6,
      rightOffset: 4,
      tickMarkFormatter: (time, tickMarkType) => {
        const sec = typeof time === 'number'
          ? time
          : (time && typeof time === 'object' && 'year' in time
              ? Date.UTC(time.year, (time.month || 1) - 1, time.day || 1) / 1000
              : 0);
        if (!sec) return '';
        const d = new Date(sec * 1000);
        // 0 = Year, 1 = Month, 2 = DayOfMonth, 3 = Time, 4 = TimeWithSeconds
        if (tickMarkType <= 2) {
          return d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });
        }
        return d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
      }
    }
  };

  const chartEl = document.getElementById('tv-lightweight-chart');
  mainChart = LightweightCharts.createChart(chartEl, {
    ...chartOpts,
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal }
  });

  candleSeries = mainChart.addCandlestickSeries({
    upColor: '#10b981',
    downColor: '#f43f5e',
    borderVisible: false,
    wickUpColor: '#10b981',
    wickDownColor: '#f43f5e'
  });

  volumeSeries = mainChart.addHistogramSeries({
    priceFormat: { type: 'volume' },
    priceScaleId: '',
    scaleMargins: { top: 0.85, bottom: 0 }
  });

  const noAutoscale = () => null;
  emaFastSeries = mainChart.addLineSeries({ color: '#38bdf8', lineWidth: 1.5, priceLineVisible: false, autoscaleInfoProvider: noAutoscale });
  emaSlowSeries = mainChart.addLineSeries({ color: '#f59e0b', lineWidth: 1.5, priceLineVisible: false, autoscaleInfoProvider: noAutoscale });
  emaMacroSeries = mainChart.addLineSeries({ color: '#a855f7', lineWidth: 2, priceLineVisible: false, autoscaleInfoProvider: noAutoscale });
  vwapSeries = mainChart.addLineSeries({ color: '#fbbf24', lineWidth: 2, priceLineVisible: false, autoscaleInfoProvider: noAutoscale });
  vwapUpperSeries = mainChart.addLineSeries({ color: 'rgba(251,191,36,0.38)', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted, priceLineVisible: false, autoscaleInfoProvider: noAutoscale });
  vwapLowerSeries = mainChart.addLineSeries({ color: 'rgba(251,191,36,0.38)', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted, priceLineVisible: false, autoscaleInfoProvider: noAutoscale });
  bbUpperSeries = mainChart.addLineSeries({ color: 'rgba(99,102,241,0.75)', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, priceLineVisible: false, autoscaleInfoProvider: noAutoscale });
  bbMiddleSeries = mainChart.addLineSeries({ color: 'rgba(99,102,241,0.45)', lineWidth: 1, priceLineVisible: false, autoscaleInfoProvider: noAutoscale });
  bbLowerSeries = mainChart.addLineSeries({ color: 'rgba(99,102,241,0.75)', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, priceLineVisible: false, autoscaleInfoProvider: noAutoscale });
  supertrendSeries = mainChart.addLineSeries({ color: '#10b981', lineWidth: 2, priceLineVisible: false, autoscaleInfoProvider: noAutoscale });

  const oscEl = document.getElementById('oscillator-chart');
  oscillatorChart = LightweightCharts.createChart(oscEl, chartOpts);
  rsiSeries = oscillatorChart.addLineSeries({ color: '#38bdf8', lineWidth: 1.8 });
  adxSeries = oscillatorChart.addLineSeries({ color: '#f59e0b', lineWidth: 1.5 });
  macdLineSeries = oscillatorChart.addLineSeries({ color: '#38bdf8', lineWidth: 1.8, visible: false });
  macdSignalSeries = oscillatorChart.addLineSeries({ color: '#f59e0b', lineWidth: 1.5, visible: false });
  macdHistSeries = oscillatorChart.addHistogramSeries({ color: 'rgba(16,185,129,0.55)', visible: false });
  rsiSeries.createPriceLine({ price: 70, color: 'rgba(244,63,94,0.35)', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed });
  rsiSeries.createPriceLine({ price: 30, color: 'rgba(16,185,129,0.35)', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed });
  adxSeries.createPriceLine({ price: 22, color: 'rgba(245,158,11,0.35)', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted });

  const eqEl = document.getElementById('equity-chart');
  equityChart = LightweightCharts.createChart(eqEl, chartOpts);
  equitySeries = equityChart.addAreaSeries({
    topColor: 'rgba(239, 68, 68, 0.35)',
    bottomColor: 'rgba(239, 68, 68, 0.02)',
    lineColor: '#ef4444',
    lineWidth: 2
  });
  drawdownSeries = equityChart.addHistogramSeries({
    color: 'rgba(244, 63, 94, 0.45)',
    priceScaleId: 'left',
    priceFormat: { type: 'percent' }
  });
  equityChart.priceScale('left').applyOptions({
    visible: true,
    borderColor: 'rgba(255,255,255,0.08)',
    scaleMargins: { top: 0.72, bottom: 0 }
  });

  window.addEventListener('resize', resizeCharts);

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => resizeCharts());
    ro.observe(chartEl);
    ro.observe(oscEl);
    ro.observe(eqEl);
  }
}

function resizeCharts() {
  const chartEl = document.getElementById('tv-lightweight-chart');
  const oscEl = document.getElementById('oscillator-chart');
  const eqEl = document.getElementById('equity-chart');
  if (mainChart && chartEl.clientWidth > 0) {
    mainChart.applyOptions({
      width: chartEl.clientWidth,
      height: chartEl.clientHeight || 520
    });
  }
  if (oscillatorChart && oscEl.clientWidth > 0) {
    oscillatorChart.applyOptions({
      width: oscEl.clientWidth,
      height: oscEl.clientHeight || 190
    });
  }
  if (equityChart && eqEl.clientWidth > 0) {
    equityChart.applyOptions({
      width: eqEl.clientWidth,
      height: eqEl.clientHeight || 190
    });
  }
}

async function toggleCardFullscreen(cardId, btnId) {
  const card = document.getElementById(cardId);
  const btn = document.getElementById(btnId);
  if (!card) return;

  const isExpanded = card.classList.contains('is-fullscreen') || document.fullscreenElement === card;
  if (!isExpanded) {
    card.classList.add('is-fullscreen');
    if (card.requestFullscreen) {
      try {
        await card.requestFullscreen();
      } catch {
        // CSS fixed fullscreen fallback already active
      }
    }
    if (btn) btn.textContent = '✕ Exit Fullscreen';
  } else {
    card.classList.remove('is-fullscreen');
    if (document.fullscreenElement === card && document.exitFullscreen) {
      try {
        await document.exitFullscreen();
      } catch {
        // Ignore
      }
    }
    if (btn) btn.textContent = '⛶ Fullscreen';
  }
  setTimeout(resizeCharts, 60);
}

function clearDynamicPriceLines() {
  for (const line of dynamicPriceLines) {
    candleSeries.removePriceLine(line);
  }
  dynamicPriceLines = [];
}

function applyLayerVisibility() {
  const showEmas = document.getElementById('toggle-emas').checked;
  const showVwap = document.getElementById('toggle-vwap').checked;
  const showBb = document.getElementById('toggle-bb')?.checked ?? false;
  const showSt = document.getElementById('toggle-supertrend')?.checked ?? true;
  const oscMode = document.getElementById('osc-mode-select')?.value || 'rsi_adx';

  emaFastSeries.applyOptions({ visible: showEmas });
  emaSlowSeries.applyOptions({ visible: showEmas });
  emaMacroSeries.applyOptions({ visible: showEmas });
  vwapSeries.applyOptions({ visible: showVwap });
  vwapUpperSeries.applyOptions({ visible: showVwap });
  vwapLowerSeries.applyOptions({ visible: showVwap });
  bbUpperSeries?.applyOptions({ visible: showBb });
  bbMiddleSeries?.applyOptions({ visible: showBb });
  bbLowerSeries?.applyOptions({ visible: showBb });
  supertrendSeries?.applyOptions({ visible: showSt });

  const showMacd = oscMode === 'macd';
  rsiSeries.applyOptions({ visible: !showMacd });
  adxSeries.applyOptions({ visible: !showMacd });
  macdLineSeries?.applyOptions({ visible: showMacd });
  macdSignalSeries?.applyOptions({ visible: showMacd });
  macdHistSeries?.applyOptions({ visible: showMacd });

  const oscLabel = document.getElementById('osc-title-label');
  const oscLegend = document.getElementById('osc-legend');
  if (oscLabel) oscLabel.textContent = showMacd ? 'MACD (12, 26, 9)' : 'RSI 14 / ADX 14';
  if (oscLegend) {
    oscLegend.innerHTML = showMacd
      ? '<span><i class="swatch cyan"></i>MACD</span><span><i class="swatch amber"></i>Signal</span>'
      : '<span><i class="swatch cyan"></i>RSI</span><span><i class="swatch amber"></i>ADX</span>';
  }
}

function isIndianSym(sym) {
  const u = String(sym || '').toUpperCase().trim();
  return /^(NIFTY|BANKNIFTY|SENSEX|FINNIFTY|MIDCPNIFTY|INDIAVIX|BANKEX|BSE|CNX)/.test(u)
    || u.endsWith('.NS') || u.endsWith('.BO') || u.startsWith('^') || u.startsWith('NSE:') || u.startsWith('BSE:');
}

function curSign(sym) {
  return isIndianSym(sym) ? '₹' : '$';
}

const TV_INDIA_MAP = {
  NIFTY50: 'NSE:NIFTY',
  NIFTY: 'NSE:NIFTY',
  NIFTYNEXT50: 'NSE:NIFTYJR',
  NIFTY100: 'NSE:CNX100',
  NIFTY200: 'NSE:CNX200',
  NIFTY500: 'NSE:CNX500',
  MIDCPNIFTY: 'NSE:MIDCPNIFTY',
  NIFTYMIDCAP50: 'NSE:NIFTYMIDCAP50',
  NIFTYMIDCAP100: 'NSE:CNXMIDCAP',
  NIFTYSMALLCAP100: 'NSE:CNXSMALLCAP',
  INDIAVIX: 'NSE:INDIAVIX',
  BANKNIFTY: 'NSE:BANKNIFTY',
  FINNIFTY: 'NSE:CNXFINANCE',
  NIFTYPSUBANK: 'NSE:CNXPSUBANK',
  NIFTYIT: 'NSE:CNXIT',
  NIFTYAUTO: 'NSE:CNXAUTO',
  NIFTYFMCG: 'NSE:CNXFMCG',
  NIFTYPHARMA: 'NSE:CNXPHARMA',
  NIFTYMETAL: 'NSE:CNXMETAL',
  NIFTYREALTY: 'NSE:CNXREALTY',
  NIFTYMEDIA: 'NSE:CNXMEDIA',
  NIFTYINFRA: 'NSE:CNXINFRA',
  NIFTYENERGY: 'NSE:CNXENERGY',
  NIFTYCOMMODITIES: 'NSE:CNXCOMMODITIES',
  SENSEX: 'BSE:SENSEX',
  BANKEX: 'BSE:BANKEX',
  BSE100: 'BSE:BSE100',
  BSE200: 'BSE:BSE200',
  BSE500: 'BSE:BSE500',
  BSEMIDCAP: 'BSE:BSEMIDCAP',
  BSESMALLCAP: 'BSE:BSESMALLCAP'
};

function toTvSymbol(pair) {
  const u = String(pair || '').toUpperCase().trim();
  if (u === 'XAU/USD' || u === 'XAUUSD') return 'OANDA:XAUUSD';
  if (TV_INDIA_MAP[u]) return TV_INDIA_MAP[u];
  if (u.startsWith('NSE:') || u.startsWith('BSE:')) return u;
  if (u.endsWith('.NS')) return `NSE:${u.slice(0, -3)}`;
  if (u.endsWith('.BO')) return `BSE:${u.slice(0, -3)}`;
  if (isIndianSym(u)) return `NSE:${u}`;
  return 'BINANCE:' + u.replace('/', '');
}

function toTvInterval(tf) {
  const map = { '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '4h': '240', '1d': 'D' };
  return map[tf] || '60';
}

function renderTradingViewProWidget() {
  const key = `${state.symbol}_${state.timeframe}`;
  if (state.tvWidgetInitializedFor === key) return;
  const container = document.getElementById('tradingview_pro_widget');
  container.innerHTML = '';

  if (typeof TradingView === 'undefined') {
    container.innerHTML = '<div class="empty-msg">TradingView script unavailable offline.</div>';
    return;
  }

  new TradingView.widget({
    autosize: true,
    symbol: toTvSymbol(state.symbol),
    interval: toTvInterval(state.timeframe),
    timezone: 'Etc/UTC',
    theme: 'dark',
    style: '1',
    locale: 'en',
    enable_publishing: false,
    allow_symbol_change: true,
    studies: ['STD;EMA', 'STD;VWAP', 'STD;RSI'],
    container_id: 'tradingview_pro_widget'
  });

  state.tvWidgetInitializedFor = key;
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function renderChecklist(id, pass) {
  const el = document.getElementById(id);
  el.className = `check-pill ${pass ? 'pass' : 'fail'}`;
  el.querySelector('strong').textContent = pass ? '✓ PASS' : 'WAIT';
}

function setAgentCell(sideId, confId, kpiId, label, voteObj) {
  const side = voteObj?.vote || 'HOLD';
  const conf = voteObj?.confidence ?? 0;
  const cls = side === 'BUY' ? 'buy' : side === 'SELL' ? 'sell' : 'hold';
  const sideEl = document.getElementById(sideId);
  if (sideEl) {
    sideEl.textContent = side;
    sideEl.className = `signal-tag ${cls}`;
  }
  const confEl = document.getElementById(confId);
  if (confEl) confEl.textContent = `${Math.round(conf)}%`;
  const kpiEl = document.getElementById(kpiId);
  if (kpiEl) {
    const col = side === 'BUY' ? '#6ee7b7' : side === 'SELL' ? '#fda4af' : '#94a3b8';
    kpiEl.textContent = `${label}: ${side} ${Math.round(conf)}%`;
    kpiEl.style.color = col;
  }
}

function renderAgentSignalsFromDiagnostics(diag) {
  const votes = diag?.councilVotes || [];
  const findVote = (needle) => votes.find(v => String(v.agent || '').toLowerCase().includes(needle));
  const trendV = findVote('regime') || findVote('multi-timeframe') || findVote('alpha');
  const liqV = findVote('structure') || findVote('liquidity') || findVote('kalman');
  const ictV = findVote('price action') || findVote('ict') || findVote('smc');
  const vwapV = findVote('kalman') || findVote('vwap');
  const structV = findVote('market structure') || findVote('structure');
  const volV = findVote('volatility') || findVote('regime');
  const fundV = findVote('macro') || findVote('fundamental');
  const flowV = findVote('order flow') || findVote('volume');
  const riskV = findVote('risk');

  setAgentCell('agent-trend-side', 'agent-trend-conf', 'agent-trend-signal', 'Trend', trendV);
  setAgentCell('agent-liquidity-side', 'agent-liquidity-conf', 'agent-liquidity-signal', 'Liq', liqV);
  setAgentCell('agent-ict-side', 'agent-ict-conf', 'agent-ict-signal', 'PA/ICT', ictV);
  setAgentCell('agent-vwap-side', 'agent-vwap-conf', 'agent-vwap-signal', 'VWAP', vwapV);
  setAgentCell('agent-market-side', 'agent-market-conf', 'agent-market-signal', 'Struct', structV);
  setAgentCell('agent-volatility-side', 'agent-volatility-conf', 'agent-volatility-signal', 'Vol', volV);
  setAgentCell('agent-fundamental-side', 'agent-fundamental-conf', 'agent-fundamental-signal', 'Macro', fundV);
  setAgentCell('agent-orderflow-side', 'agent-orderflow-conf', 'of-agent-kpi-ignored', 'Flow', flowV);
  setAgentCell('agent-risk-side', 'agent-risk-conf', 'agent-risk-signal', 'Risk', riskV);

  // Chief Trading Agent KPI Card
  const buys = votes.filter(v => v.vote === 'BUY').length;
  const sells = votes.filter(v => v.vote === 'SELL').length;
  const holds = votes.filter(v => v.vote === 'HOLD').length;
  const vetoes = votes.filter(v => v.veto).length;
  const chiefSide = vetoes > 0 ? 'HOLD' : buys > sells && buys >= 2 ? 'BUY' : sells > buys && sells >= 2 ? 'SELL' : 'HOLD';
  const chiefSideEl = document.getElementById('agent-chief-side');
  const chiefConfEl = document.getElementById('agent-chief-confidence');
  const chiefReasonEl = document.getElementById('agent-chief-reason');
  if (chiefSideEl) {
    chiefSideEl.textContent = chiefSide;
    chiefSideEl.className = `signal-tag ${chiefSide === 'BUY' ? 'buy' : chiefSide === 'SELL' ? 'sell' : 'hold'}`;
  }
  if (chiefConfEl) {
    chiefConfEl.textContent = `${Math.round(diag?.score || 0)}%`;
  }
  if (chiefReasonEl) {
    chiefReasonEl.textContent = vetoes > 0
      ? `Risk Veto (${vetoes}) · ${buys}B/${sells}S/${holds}H · ${diag?.structureState || 'NEUTRAL'}`
      : `Consensus ${buys} BUY · ${sells} SELL · ${holds} HOLD | Flow: ${flowV ? `${flowV.vote} (${Math.round(flowV.confidence)}%)` : '—'}`;
  }
}

function renderSetupDiagnostics(diag) {
  if (!diag) return;
  renderAgentSignalsFromDiagnostics(diag);
  const score = Math.min(100, Math.max(0, diag.score || 0));
  document.getElementById('setup-score-badge').textContent = `${score}%`;

  const circumference = 113.1;
  const offset = circumference - (score / 100) * circumference;
  document.getElementById('setup-gauge-ring').style.strokeDashoffset = offset.toFixed(1);

  renderChecklist('chk-ema', diag.emaAligned);
  renderChecklist('chk-vwap', diag.vwapReaction);
  renderChecklist('chk-sweep', diag.liquiditySwept);
  renderChecklist('chk-wick', diag.wickConfirmed);

  const cs = curSign(state.symbol);
  document.getElementById('setup-ssl').textContent = `${cs}${diag.sellSideLiquidity.toLocaleString()}`;
  document.getElementById('setup-vwap').textContent = `${cs}${diag.vwap.toLocaleString()}`;
  document.getElementById('setup-bsl').textContent = `${cs}${diag.buySideLiquidity.toLocaleString()}`;
  const entryEl = document.getElementById('setup-entry');
  if (entryEl) entryEl.textContent = `${cs}${diag.suggestedEntry.toLocaleString()}`;
  document.getElementById('setup-sl').textContent = `${cs}${diag.suggestedStopLoss.toLocaleString()}`;
  document.getElementById('setup-tp').textContent = `${cs}${diag.suggestedTakeProfit.toLocaleString()}`;

  const banner = document.getElementById('great-entry-banner');
  const qBadge = document.getElementById('setup-quality-badge');
  const stState = document.getElementById('setup-structure-state');
  const levelsText = document.getElementById('great-entry-text');
  if (banner && qBadge && stState && levelsText) {
    const verdict = diag.verdict || (diag.isGreatEntry ? 'CLEAN' : score >= 60 ? 'OK' : score >= 40 ? 'RISKY' : 'DANGER');
    const quality = diag.entryQuality || 'WAIT';
    qBadge.textContent = diag.isGreatEntry ? `⚡ ${verdict} · ${quality}` : `${verdict} · ${quality}`;
    qBadge.className = `quality-badge ${verdict === 'CLEAN' || quality === 'A+ ENTRY' ? 'aplus' : verdict === 'OK' || quality === 'HIGH' ? 'high' : ''}`;
    stState.textContent = `${diag.structureState || 'RANGING'} · ${diag.sweepType || 'NONE'} · RVOL ${diag.rvolRatio ?? 1}x`;
    banner.classList.toggle('great', Boolean(diag.isGreatEntry));
    const redFlag = (diag.redFlags && diag.redFlags[0]) || null;
    const capMsg = (diag.caps && diag.caps[0]) || null;
    if (redFlag) {
      levelsText.textContent = `RED FLAG: ${redFlag}`;
    } else if (capMsg) {
      levelsText.textContent = `CAPPED (${verdict}): ${capMsg}`;
    } else if (diag.councilVotes && diag.councilVotes.length > 0) {
      const buys = diag.councilVotes.filter(v => v.vote === 'BUY').length;
      const sells = diag.councilVotes.filter(v => v.vote === 'SELL').length;
      const vetoes = diag.councilVotes.filter(v => v.veto).length;
      levelsText.textContent = diag.isGreatEntry
        ? `COUNCIL ${buys > sells ? 'BUY' : 'SELL'} (${diag.suggestedRiskMultiplier || 1}x) @ ${cs}${diag.suggestedEntry.toFixed(2)} | SL ${cs}${diag.suggestedStopLoss.toFixed(2)} | TP ${cs}${diag.suggestedTakeProfit.toFixed(2)}`
        : `Council Vote: ${buys} BUY · ${sells} SELL · ${vetoes} VETO | SSL ${cs}${diag.sellSideLiquidity.toFixed(2)} | VWAP ${cs}${diag.vwap.toFixed(2)}`;
    } else if (diag.isGreatEntry) {
      levelsText.textContent = `GREAT ENTRY @ ${cs}${diag.suggestedEntry.toFixed(2)} | SL ${cs}${diag.suggestedStopLoss.toFixed(2)} | TP ${cs}${diag.suggestedTakeProfit.toFixed(2)}`;
    } else {
      levelsText.textContent = `Watching SSL ${cs}${diag.sellSideLiquidity.toFixed(2)} & VWAP ${cs}${diag.vwap.toFixed(2)} for confirmed reaction`;
    }
  }
}

function syncAssetPills() {
  document.querySelectorAll('#asset-pills .asset-pill').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.sym === state.symbol);
  });
}

async function loadMtfMatrix() {
  try {
    const res = await fetchJson(`/api/mtf?symbol=${encodeURIComponent(state.symbol)}&timeframe=${encodeURIComponent(state.timeframe)}`);
    const container = document.getElementById('mtf-matrix');
    container.innerHTML = res.matrix
      .map(item => {
        const cls = item.bias === 'BULLISH' ? 'bull' : item.bias === 'BEARISH' ? 'bear' : '';
        const arrow = item.bias === 'BULLISH' ? '▲' : item.bias === 'BEARISH' ? '▼' : '•';
        return `<span class="mtf-chip ${cls}" title="RSI ${item.rsi} | ADX ${item.adx}">${item.timeframe} ${arrow}</span>`;
      })
      .join('');
  } catch {
    // Non-fatal
  }
}

async function loadMarket() {
  const statusEl = document.getElementById('chart-status');
  statusEl.textContent = `Loading ${state.symbol} (${state.timeframe})...`;
  const s = getSettingsFromUI();

  try {
    const qs = new URLSearchParams({
      symbol: state.symbol,
      timeframe: state.timeframe,
      strategy: state.strategy,
      limit: '2500',
      fastEma: String(s.fastEmaPeriod),
      slowEma: String(s.slowEmaPeriod),
      macroEma: String(s.macroEmaPeriod),
      lookback: String(s.liquidityLookback),
      minWick: String(s.minWickRatio),
      rr: String(s.riskRewardRatio),
      tpPercent: String(s.tpPercent || 0),
      slPercent: String(s.slPercent || 0),
      rsiPeriod: String(s.rsiPeriod || 14),
      adxPeriod: String(s.adxPeriod || 14),
      bbPeriod: String(s.bbPeriod || 20),
      bbStdDev: String(s.bbStdDev || 2),
      supertrendMultiplier: String(s.supertrendMultiplier || 3)
    });

    const data = await fetchJson(`/api/market?${qs.toString()}`);

    const dedupeAsc = (arr, isCandle = false) => {
      if (!Array.isArray(arr)) return [];
      const map = new Map();
      for (const item of arr) {
        if (!item || item.time == null || !Number.isFinite(Number(item.time))) continue;
        if (isCandle) {
          if (!Number.isFinite(item.open) || !Number.isFinite(item.high) || !Number.isFinite(item.low) || !Number.isFinite(item.close)) continue;
        } else if (item.value == null || !Number.isFinite(Number(item.value))) {
          continue;
        }
        map.set(Number(item.time), item);
      }
      return Array.from(map.values()).sort((a, b) => a.time - b.time);
    };

    const cleanCandles = dedupeAsc(data.candles, true);
    candleSeries.setData(cleanCandles);
    volumeSeries.setData(
      cleanCandles.map(c => ({
        time: c.time,
        value: Number.isFinite(c.volume) ? c.volume : 0,
        color: c.close >= c.open ? 'rgba(16, 185, 129, 0.32)' : 'rgba(244, 63, 94, 0.32)'
      }))
    );

    emaFastSeries.setData(dedupeAsc(data.indicators?.emaFast));
    emaSlowSeries.setData(dedupeAsc(data.indicators?.emaSlow));
    emaMacroSeries.setData(dedupeAsc(data.indicators?.emaMacro));
    vwapSeries.setData(dedupeAsc(data.indicators?.vwap));
    vwapUpperSeries.setData(dedupeAsc(data.indicators?.vwapUpper));
    vwapLowerSeries.setData(dedupeAsc(data.indicators?.vwapLower));
    if (data.indicators?.bbUpper) bbUpperSeries?.setData(dedupeAsc(data.indicators.bbUpper));
    if (data.indicators?.bbMiddle) bbMiddleSeries?.setData(dedupeAsc(data.indicators.bbMiddle));
    if (data.indicators?.bbLower) bbLowerSeries?.setData(dedupeAsc(data.indicators.bbLower));
    if (data.indicators?.supertrend) supertrendSeries?.setData(dedupeAsc(data.indicators.supertrend));
    rsiSeries.setData(dedupeAsc(data.indicators?.rsiSeries));
    adxSeries.setData(dedupeAsc(data.indicators?.adxSeries));
    if (data.indicators?.macdLine) macdLineSeries?.setData(dedupeAsc(data.indicators.macdLine));
    if (data.indicators?.macdSignal) macdSignalSeries?.setData(dedupeAsc(data.indicators.macdSignal));
    if (data.indicators?.macdHist) {
      macdHistSeries?.setData(
        dedupeAsc(data.indicators.macdHist).map(p => ({
          time: p.time,
          value: p.value,
          color: p.value >= 0 ? 'rgba(16,185,129,0.55)' : 'rgba(244,63,94,0.55)'
        }))
      );
    }

    applyLayerVisibility();

    document.getElementById('metric-symbol').textContent = state.symbol === 'XAU/USD'
      ? 'XAU/USD · GOLD'
      : isIndianSym(state.symbol)
        ? `${state.symbol} · INDIA INDEX`
        : state.symbol;
    const cs = curSign(state.symbol);
    document.getElementById('metric-price').textContent = `${cs}${Number(data.ticker.last).toLocaleString(undefined, { maximumFractionDigits: 4 })}`;

    const change = Number(data.ticker.changePercent || 0);
    const changeEl = document.getElementById('metric-change');
    changeEl.textContent = `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`;
    changeEl.className = `change-badge ${change >= 0 ? 'up' : 'down'}`;

    document.getElementById('metric-vwap').textContent = `Session VWAP: ${cs}${data.metrics?.vwap != null ? data.metrics.vwap.toLocaleString() : '—'}`;
    const regimeEl = document.getElementById('metric-regime');
    regimeEl.textContent = data.metrics.regime;
    regimeEl.className = `regime-tag ${data.metrics.regimeBadge}`;
    document.getElementById('metric-adx').textContent = `ADX ${data.metrics.adx} · RSI ${data.metrics.rsi} · ATR ${cs}${data.metrics.atr}`;
    document.getElementById('metric-ema200').textContent = `200 EMA Anchor: ${cs}${data.metrics.ema200 ?? '—'}`;
    if (data.marketStatus) {
      state.marketStatus = data.marketStatus;
      renderMarketStatusBadge(data.marketStatus);
    }

    const sigEl = document.getElementById('metric-signal');
    sigEl.textContent = data.signal.type;
    sigEl.className = `signal-tag ${data.signal.type.toLowerCase()}`;
    document.getElementById('metric-signal-reason').textContent = data.signal.reason;

    if (data.diagnostics) renderSetupDiagnostics(data.diagnostics);
    state.lastDiagnostics = data.diagnostics || null;
    state.lastSignal = data.signal || null;
    updateDynamicChartLines(data.diagnostics, data.signal, state.activePosition);

    if (cleanCandles.length > 100) {
      const visRange = { from: cleanCandles.length - 100, to: cleanCandles.length + 4 };
      mainChart.timeScale().setVisibleLogicalRange(visRange);
      oscillatorChart.timeScale().setVisibleLogicalRange(visRange);
    } else {
      mainChart.timeScale().fitContent();
      oscillatorChart.timeScale().fitContent();
    }
    mainChart.priceScale('right').applyOptions({ scaleMargins: { top: 0.06, bottom: 0.1 } });
    if (data.candles.length > 0) {
      state.lastCandleTimeSec = data.candles[data.candles.length - 1].time;
      state.lastTickPrice = Number(data.ticker.last);
    }
    statusEl.textContent = `${data.candles.length} candles`;
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  }
}

function getTimeframeSeconds(tf) {
  const map = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 };
  return map[tf] || 3600;
}

function renderMarketStatusBadge(ms) {
  const el = document.getElementById('metric-market-status');
  if (!el || !ms) return;
  const nowIst = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
  const datePart = ms.istDate || new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  el.textContent = `${ms.session} · ${datePart} ${nowIst} IST`;
  el.title = ms.reason || ms.istTimestamp || '';
  if (ms.session === 'MARKET_CLOSED') {
    el.className = 'regime-tag bear';
  } else if (ms.session === 'NSE_OPEN_VOL') {
    el.className = 'regime-tag chop';
  } else {
    el.className = 'regime-tag bull';
  }
}

function updateCountdownClock() {
  if (state.marketStatus) renderMarketStatusBadge(state.marketStatus);
  const el = document.getElementById('candle-countdown');
  if (!el) return;
  const step = getTimeframeSeconds(state.timeframe);
  const isIndia = state.marketStatus?.exchange === 'NSE' || state.marketStatus?.exchange === 'BSE';
  const nowSec = Math.floor(Date.now() / 1000) + (isIndia ? 19800 : 0);
  const remaining = step - (nowSec % step);
  const hrs = Math.floor(remaining / 3600);
  const mins = Math.floor((remaining % 3600) / 60);
  const secs = remaining % 60;
  const pad = n => String(n).padStart(2, '0');
  el.textContent = hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function safeSeriesUpdate(series, point, minTime) {
  if (!series || !point || point.time === undefined || point.value === undefined) return;
  if (minTime && point.time < minTime) return;
  try {
    series.update(point);
  } catch {
    // Ignore out-of-order candle edge ticks without breaking live UI
  }
}

function applyLiveTick(tick) {
  if (!tick || !tick.candle) return;
  state.tickSeq += 1;

  // Update active candle & volume bar live without resetting chart zoom
  if (!state.lastCandleTimeSec || tick.candle.time >= state.lastCandleTimeSec) {
    state.lastCandleTimeSec = tick.candle.time;
    try {
      candleSeries.update(tick.candle);
      volumeSeries.update({
        time: tick.candle.time,
        value: tick.candle.volume,
        color: tick.candle.close >= tick.candle.open ? 'rgba(16, 185, 129, 0.35)' : 'rgba(244, 63, 94, 0.35)'
      });
    } catch {
      // Ignore chart timestamp collision
    }
  }

  // Update tail indicators only when analytics recalculated (avoids 15x canvas redraws per fast tick)
  if (tick.tail && tick.analyticsUpdated !== false) {
    safeSeriesUpdate(emaFastSeries, tick.tail.emaFast, tick.candle.time);
    safeSeriesUpdate(emaSlowSeries, tick.tail.emaSlow, tick.candle.time);
    safeSeriesUpdate(emaMacroSeries, tick.tail.emaMacro, tick.candle.time);
    safeSeriesUpdate(vwapSeries, tick.tail.vwap, tick.candle.time);
    safeSeriesUpdate(vwapUpperSeries, tick.tail.vwapUpper, tick.candle.time);
    safeSeriesUpdate(vwapLowerSeries, tick.tail.vwapLower, tick.candle.time);
    safeSeriesUpdate(bbUpperSeries, tick.tail.bbUpper, tick.candle.time);
    safeSeriesUpdate(bbMiddleSeries, tick.tail.bbMiddle, tick.candle.time);
    safeSeriesUpdate(bbLowerSeries, tick.tail.bbLower, tick.candle.time);
    safeSeriesUpdate(supertrendSeries, tick.tail.supertrend, tick.candle.time);
    safeSeriesUpdate(rsiSeries, tick.tail.rsi, tick.candle.time);
    safeSeriesUpdate(adxSeries, tick.tail.adx, tick.candle.time);
    safeSeriesUpdate(macdLineSeries, tick.tail.macdLine, tick.candle.time);
    safeSeriesUpdate(macdSignalSeries, tick.tail.macdSignal, tick.candle.time);
    if (tick.tail.macdHist) {
      safeSeriesUpdate(macdHistSeries, {
        ...tick.tail.macdHist,
        color: tick.tail.macdHist.value >= 0 ? 'rgba(16,185,129,0.55)' : 'rgba(244,63,94,0.55)'
      }, tick.candle.time);
    }
  }
  if (tick.calcMs !== undefined) {
    const statusEl = document.getElementById('chart-status');
    if (statusEl) statusEl.textContent = `${state.symbol} (${state.timeframe}) · ${tick.calcMs}ms`;
  }

  // Flash Price Tick
  const cs = curSign(state.symbol);
  const priceEl = document.getElementById('metric-price');
  const newPrice = Number(tick.ticker.last);
  priceEl.textContent = `${cs}${newPrice.toLocaleString(undefined, { maximumFractionDigits: 4 })}`;
  if (state.lastTickPrice !== null && newPrice !== state.lastTickPrice) {
    priceEl.classList.remove('price-flash-up', 'price-flash-down');
    void priceEl.offsetWidth;
    priceEl.classList.add(newPrice > state.lastTickPrice ? 'price-flash-up' : 'price-flash-down');
  }
  state.lastTickPrice = newPrice;

  if (tick.ticker && tick.ticker.changePercent !== undefined) {
    const change = Number(tick.ticker.changePercent || 0);
    const changeEl = document.getElementById('metric-change');
    changeEl.textContent = `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`;
    changeEl.className = `change-badge ${change >= 0 ? 'up' : 'down'}`;
  }

  if (tick.metrics) {
    document.getElementById('metric-vwap').textContent = `Session VWAP: ${cs}${tick.metrics.vwap.toLocaleString()}`;
    const regimeEl = document.getElementById('metric-regime');
    regimeEl.textContent = tick.metrics.regime;
    regimeEl.className = `regime-tag ${tick.metrics.regimeBadge}`;
    document.getElementById('metric-adx').textContent = `ADX ${tick.metrics.adx} · RSI ${tick.metrics.rsi} · ATR ${cs}${tick.metrics.atr}`;
    document.getElementById('metric-ema200').textContent = `200 EMA Anchor: ${cs}${tick.metrics.ema200 ?? '—'}`;
  }

  if (tick.signal) {
    const sigEl = document.getElementById('metric-signal');
    sigEl.textContent = tick.signal.type;
    sigEl.className = `signal-tag ${tick.signal.type.toLowerCase()}`;
    document.getElementById('metric-signal-reason').textContent = tick.signal.reason;
  }

  if (tick.workerLive) {
    const wl = tick.workerLive;
    state.activePosition = wl.position || null;
    document.getElementById('metric-equity').textContent = `$${wl.equity.toFixed(2)}`;
    document.getElementById('worker-cash').textContent = `$${wl.cashBalance.toFixed(2)}`;
    document.getElementById('metric-winrate').textContent = `WR: ${(wl.winRate || 0).toFixed(1)}% (${wl.tradesCount || 0}t)`;

    const realEl = document.getElementById('worker-realized');
    const realPnl = wl.realizedPnl || 0;
    realEl.textContent = `${realPnl >= 0 ? '+' : ''}$${realPnl.toFixed(2)}`;
    realEl.className = realPnl >= 0 ? 'green' : 'red';

    const unrEl = document.getElementById('metric-unrealized');
    unrEl.textContent = `Unrealized: ${wl.unrealizedPnl >= 0 ? '+' : ''}$${wl.unrealizedPnl.toFixed(2)} (${wl.unrealizedPnlPercent >= 0 ? '+' : ''}${wl.unrealizedPnlPercent.toFixed(2)}%)`;
    unrEl.className = `kpi-sub mono ${wl.unrealizedPnl >= 0 ? 'green' : 'red'}`;

    renderGoalProgress(wl.equity, wl.targetEquity || 100000);
    renderPositionCard(wl.position, wl.unrealizedPnl, wl.unrealizedPnlPercent, wl.markPrice, wl.positions, wl.priceBySymbol);
  }

  if ((tick.diagnostics || tick.signal) && (state.tickSeq % 3 === 1 || tick.signal?.type !== 'HOLD')) {
    if (tick.diagnostics) {
      state.lastDiagnostics = tick.diagnostics;
      renderSetupDiagnostics(tick.diagnostics);
    }
    if (tick.signal) state.lastSignal = tick.signal;
    updateDynamicChartLines(state.lastDiagnostics, state.lastSignal, state.activePosition);
  }

  document.getElementById('chart-status').textContent = `Tick #${state.tickSeq} · ${new Date(tick.timestamp).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })} IST`;
}

function updateDynamicChartLines(diagnostics, signal, position) {
  clearDynamicPriceLines();
  if (document.getElementById('toggle-liquidity').checked && diagnostics) {
    dynamicPriceLines.push(
      candleSeries.createPriceLine({ price: diagnostics.buySideLiquidity, color: '#ec4899', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, title: 'BSL' }),
      candleSeries.createPriceLine({ price: diagnostics.sellSideLiquidity, color: '#38bdf8', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, title: 'SSL' })
    );
    if (diagnostics.activeFvg && diagnostics.activeFvg.top && diagnostics.activeFvg.bottom) {
      const fvgCol = diagnostics.activeFvg.type === 'BULLISH' ? 'rgba(16,185,129,0.55)' : 'rgba(244,63,94,0.55)';
      dynamicPriceLines.push(
        candleSeries.createPriceLine({ price: diagnostics.activeFvg.top, color: fvgCol, lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted, title: `${diagnostics.activeFvg.type} FVG ↑` }),
        candleSeries.createPriceLine({ price: diagnostics.activeFvg.bottom, color: fvgCol, lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted, title: `${diagnostics.activeFvg.type} FVG ↓` })
      );
    }
  }

  // Render live BUY / SELL / Structure / Sweep markers on the candlestick chart
  try {
    const chartMarkers = [];
    if (position && position.symbol === state.symbol && position.entryTime) {
      const isLong = (position.side || 'LONG') === 'LONG';
      chartMarkers.push({
        time: Math.floor(position.entryTime / 1000),
        position: isLong ? 'belowBar' : 'aboveBar',
        color: isLong ? '#10b981' : '#f43f5e',
        shape: isLong ? 'arrowUp' : 'arrowDown',
        text: `${isLong ? 'BUY' : 'SELL'} @ ${Number(position.entryPrice).toFixed(2)}`
      });
    }
    if (diagnostics && signal?.timestamp) {
      const tsSec = Math.floor(signal.timestamp / 1000);
      if (diagnostics.structureEvent && diagnostics.structureEvent !== 'NONE') {
        const isBullEv = diagnostics.structureEvent.includes('BULL');
        chartMarkers.push({
          time: tsSec,
          position: isBullEv ? 'belowBar' : 'aboveBar',
          color: isBullEv ? '#38bdf8' : '#f59e0b',
          shape: 'circle',
          text: diagnostics.structureEvent.replace('_', ' ')
        });
      }
      if (signal.type === 'BUY' || signal.type === 'SELL') {
        const isBuySig = signal.type === 'BUY';
        chartMarkers.push({
          time: tsSec,
          position: isBuySig ? 'belowBar' : 'aboveBar',
          color: isBuySig ? '#10b981' : '#f43f5e',
          shape: isBuySig ? 'arrowUp' : 'arrowDown',
          text: `${signal.type} (${Math.round(diagnostics.score ?? 0)})`
        });
      }
    }
    chartMarkers.sort((a, b) => a.time - b.time);
    candleSeries.setMarkers(chartMarkers);
  } catch {
    // ignore if chart series not yet initialized
  }

  // When an open position exists on the viewed symbol, lock chart lines to the actual trade Entry / SL / TP
  if (position && position.symbol === state.symbol) {
    dynamicPriceLines.push(
      candleSeries.createPriceLine({ price: position.entryPrice, color: '#38bdf8', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Solid, title: 'ENTRY' })
    );
    if (position.stopLoss) {
      dynamicPriceLines.push(
        candleSeries.createPriceLine({ price: position.stopLoss, color: '#f43f5e', lineWidth: 2, lineStyle: LightweightCharts.LineStyle.Solid, title: position.manualTargetsLocked ? 'SL (LOCKED)' : 'SL (LIVE)' })
      );
    }
    if (position.takeProfit) {
      dynamicPriceLines.push(
        candleSeries.createPriceLine({ price: position.takeProfit, color: '#10b981', lineWidth: 2, lineStyle: LightweightCharts.LineStyle.Solid, title: 'TP (LOCKED)' })
      );
    }
    return;
  }

  if (signal?.stopLoss || diagnostics?.suggestedStopLoss) {
    dynamicPriceLines.push(candleSeries.createPriceLine({ price: signal?.stopLoss || diagnostics.suggestedStopLoss, color: '#f43f5e', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted, title: 'SL' }));
  }
  if (signal?.takeProfit || diagnostics?.suggestedTakeProfit) {
    dynamicPriceLines.push(candleSeries.createPriceLine({ price: signal?.takeProfit || diagnostics.suggestedTakeProfit, color: '#10b981', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted, title: 'TP' }));
  }
}

function stopLiveStream() {
  if (liveStreamTimer) {
    clearInterval(liveStreamTimer);
    liveStreamTimer = null;
  }
  const pill = document.getElementById('stream-status-pill');
  const btn = document.getElementById('btn-toggle-stream');
  if (pill) {
    pill.classList.remove('active');
    pill.innerHTML = '<span class="pulse-dot"></span> PAUSED';
  }
  if (btn) btn.textContent = 'Resume';
}

function startLiveStream() {
  stopLiveStream();
  if (!state.streamEnabled) return;

  const pill = document.getElementById('stream-status-pill');
  const btn = document.getElementById('btn-toggle-stream');
  if (pill) {
    pill.classList.add('active');
    pill.innerHTML = '<span class="pulse-dot"></span> LIVE · 1.2s';
  }
  if (btn) btn.textContent = 'Pause';

  const runTick = async () => {
    if (!state.streamEnabled || document.hidden || liveTickInFlight) return;
    liveTickInFlight = true;
    try {
      const s = getSettingsFromUI();
      const qs = new URLSearchParams({
        symbol: state.symbol,
        timeframe: state.timeframe,
        strategy: state.strategy,
        fastEma: String(s.fastEmaPeriod),
        slowEma: String(s.slowEmaPeriod),
        macroEma: String(s.macroEmaPeriod),
        lookback: String(s.liquidityLookback),
        minWick: String(s.minWickRatio),
        rr: String(s.riskRewardRatio),
        tpPercent: String(s.tpPercent || 0),
        slPercent: String(s.slPercent || 0),
        rsiPeriod: String(s.rsiPeriod || 14),
        adxPeriod: String(s.adxPeriod || 14),
        bbPeriod: String(s.bbPeriod || 20),
        bbStdDev: String(s.bbStdDev || 2),
        supertrendMultiplier: String(s.supertrendMultiplier || 3)
      });
      const tick = await fetchJson(`/api/live-tick?${qs.toString()}`);
      applyLiveTick(tick);
    } catch {
      // Keep polling across transient hiccups
    } finally {
      liveTickInFlight = false;
    }
  };

  void runTick();
  liveStreamTimer = setInterval(() => {
    void runTick();
  }, 1200);
}

async function runBacktest() {
  const btn = document.getElementById('btn-run-backtest');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Running...';
  }
  const settings = getSettingsFromUI();

  try {
    const res = await fetchJson('/api/backtest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: state.symbol,
        timeframe: state.timeframe,
        strategy: state.strategy,
        limit: 500,
        settings
      })
    });

    const markers = [];
    for (const t of res.trades) {
      markers.push({ time: t.entryTimeSec, position: 'belowBar', color: '#10b981', shape: 'arrowUp', text: `BUY` });
      markers.push({ time: t.exitTimeSec, position: 'aboveBar', color: t.pnl >= 0 ? '#fbbf24' : '#f43f5e', shape: 'arrowDown', text: `${t.pnl >= 0 ? '+' : ''}${t.pnlPercent.toFixed(1)}%` });
    }
    markers.sort((a, b) => a.time - b.time);
    candleSeries?.setMarkers(markers);

    equitySeries?.setData(res.equityCurve.map(p => ({ time: p.time, value: p.value })));
    drawdownSeries?.setData(res.equityCurve.map(p => ({ time: p.time, value: p.drawdown })));
    equityChart?.timeScale().fitContent();

    const eqSumEl = document.getElementById('equity-summary');
    if (eqSumEl) eqSumEl.textContent = `$${res.finalBalance.toFixed(2)} (${res.totalPnlPercent >= 0 ? '+' : ''}${res.totalPnlPercent.toFixed(2)}%)`;

    const retEl = document.getElementById('bt-return');
    if (retEl) {
      retEl.textContent = `${res.totalPnlPercent >= 0 ? '+' : ''}${res.totalPnlPercent.toFixed(2)}%`;
      retEl.className = `big-stat mono ${res.totalPnlPercent >= 0 ? 'green' : 'red'}`;
    }

    const wrEl = document.getElementById('bt-winrate');
    if (wrEl) wrEl.textContent = `${res.winRate.toFixed(1)}%`;
    const pfEl = document.getElementById('bt-pf');
    if (pfEl) pfEl.textContent = `${res.profitFactor}`;
    const ddEl = document.getElementById('bt-dd');
    if (ddEl) ddEl.textContent = `${res.maxDrawdownPercent.toFixed(2)}%`;
    if (document.getElementById('bt-sharpe')) document.getElementById('bt-sharpe').textContent = `${res.sharpeRatio ?? 0}`;
    if (document.getElementById('bt-sortino')) document.getElementById('bt-sortino').textContent = `${res.sortinoRatio ?? 0}`;
    if (document.getElementById('bt-expectancy')) {
      const exp = Number(res.expectancy || 0);
      const expEl = document.getElementById('bt-expectancy');
      expEl.textContent = `${exp >= 0 ? '+' : ''}$${exp.toFixed(2)}`;
      expEl.className = `big-stat mono ${exp >= 0 ? 'green' : 'red'}`;
    }
    if (document.getElementById('bt-costs')) {
      const totalCost = Number(res.totalFeesPaid || 0) + Number(res.totalSlippageCost || 0);
      document.getElementById('bt-costs').textContent = `$${totalCost.toFixed(2)}`;
    }
    const countEl = document.getElementById('bt-trade-count');
    if (countEl) countEl.textContent = res.totalTrades;

    const tbody = document.getElementById('bt-trades-tbody');
    if (tbody) {
      if (res.trades.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" class="empty-msg">No trades triggered in this window (Capital preserved).</td></tr>';
      } else {
        tbody.innerHTML = res.trades
          .slice()
          .reverse()
          .map((t, idx) => `
            <tr>
              <td class="mono">#${res.trades.length - idx}</td>
              <td><span class="signal-tag ${t.type === 'SHORT' ? 'sell' : 'buy'}">${t.type}</span></td>
              <td class="mono">$${t.entryPrice.toFixed(2)}</td>
              <td class="mono">$${t.exitPrice.toFixed(2)}</td>
              <td class="mono ${t.pnl >= 0 ? 'green' : 'red'}">${t.pnl >= 0 ? '+' : ''}$${t.pnl.toFixed(2)}</td>
              <td class="mono ${t.pnl >= 0 ? 'green' : 'red'}">${t.pnlPercent >= 0 ? '+' : ''}${t.pnlPercent.toFixed(2)}%</td>
              <td class="mono muted">$${Number(t.feesPaid || 0).toFixed(2)}</td>
              <td>${t.exitReason}</td>
            </tr>
          `)
          .join('');
      }
    }
  } catch (err) {
    showToast(`Backtest error: ${err.message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '▶ Re-Run Backtest';
    }
  }
}

async function scanSetups() {
  const tbody = document.getElementById('scanner-tbody');
  tbody.innerHTML = '<tr><td colspan="8" class="empty-msg">Scanning markets...</td></tr>';
  const s = getSettingsFromUI();

  try {
    const qs = new URLSearchParams({
      timeframe: state.timeframe,
      market: state.scannerMarket || 'all',
      fastEma: String(s.fastEmaPeriod),
      slowEma: String(s.slowEmaPeriod),
      macroEma: String(s.macroEmaPeriod),
      lookback: String(s.liquidityLookback),
      minWick: String(s.minWickRatio)
    });
    const res = await fetchJson(`/api/setups/scan?${qs.toString()}`);

    tbody.innerHTML = res.setups
      .map(item => {
        const d = item.diagnostics;
        const score = d ? d.score : 0;
        const cs = item.currency === 'INR' || isIndianSym(item.symbol) ? '₹' : '$';
        const tag = item.market === 'INDIA' ? ' <span class="model-chip">🇮🇳 NSE/BSE</span>' : '';
        return `
          <tr>
            <td><strong>${item.symbol}</strong>${tag}</td>
            <td class="mono">${cs}${Number(item.price).toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
            <td><span class="model-chip mono">${score}%</span></td>
            <td>${d ? d.sweepType : 'NONE'}</td>
            <td class="mono">${d ? `${cs}${d.sellSideLiquidity.toFixed(1)} / ${cs}${d.buySideLiquidity.toFixed(1)}` : '—'}</td>
            <td class="mono">${d ? `${cs}${d.vwap.toFixed(1)}` : '—'}</td>
            <td><span class="signal-tag ${item.signal.toLowerCase()}">${item.signal}</span></td>
            <td>
              <button class="chip-btn" onclick="selectScannedAsset('${item.symbol}')">Inspect</button>
              <button class="chip-btn" onclick="quickPaperBuy('${item.symbol}')">Buy</button>
            </td>
          </tr>
        `;
      })
      .join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-msg">Error: ${err.message}</td></tr>`;
  }
}

window.selectScannedAsset = async function selectScannedAsset(symbol) {
  state.symbol = symbol;
  syncAssetPills();
  const idxSel = document.getElementById('indian-index-quick-select');
  if (idxSel) {
    idxSel.value = Array.from(idxSel.options).some(o => o.value === symbol) ? symbol : '';
  }
  switchView('terminal');
  saveUiSession();
  await Promise.all([loadMarket(), loadMtfMatrix(), runBacktest(), refreshTerminalOrderFlow()]);
  startLiveStream();
  showToast(`Loaded ${symbol} live stream`);
};

window.quickPaperBuy = async function quickPaperBuy(symbol) {
  const res = await fetchJson('/api/webhook/tradingview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbol, action: 'BUY', timeframe: state.timeframe })
  });
  renderWorkerState(res.workerState);
  showToast(`Paper BUY executed on ${symbol}`);
};

function renderMacroSnapshot(snap) {
  if (!snap) return;
  const badge = document.getElementById('news-regime-badge');
  const summary = document.getElementById('news-regime-summary');
  const reg = snap.overallRegime || 'NEUTRAL';
  if (badge) {
    badge.textContent = reg;
    const isGoodReg = reg === 'DOVISH_LIQUIDITY' || reg === 'RISK_ON';
    const isBadReg = reg === 'HAWKISH_TIGHTENING' || reg === 'RISK_OFF';
    badge.style.color = isGoodReg ? '#10b981' : isBadReg ? '#f43f5e' : '#38bdf8';
    badge.style.borderColor = isGoodReg ? 'rgba(16,185,129,0.45)' : isBadReg ? 'rgba(244,63,94,0.45)' : 'rgba(56,189,248,0.35)';
  }
  if (summary) summary.textContent = snap.regimeSummary || '';

  const renderBucket = (key, scoreId, driverId) => {
    const b = snap.buckets?.[key];
    const sEl = document.getElementById(scoreId);
    const dEl = document.getElementById(driverId);
    if (sEl && b) {
      sEl.textContent = `${b.score >= 0 ? '+' : ''}${b.score} (${b.bias})`;
      sEl.className = `big-stat mono ${b.score >= 15 ? 'green' : b.score <= -15 ? 'red' : ''}`;
    }
    if (dEl && b) {
      dEl.textContent = (b.topDrivers && b.topDrivers[0]) || 'No major catalyst';
    }
  };
  renderBucket('gold', 'news-gold-score', 'news-gold-driver');
  renderBucket('crypto', 'news-crypto-score', 'news-crypto-driver');
  renderBucket('india', 'news-india-score', 'news-india-driver');

  const tbody = document.getElementById('news-headlines-tbody');
  if (tbody) {
    const items = snap.headlines || [];
    tbody.innerHTML = items.length === 0
      ? '<tr><td colspan="6" class="empty-msg">No headlines returned yet.</td></tr>'
      : items.map(h => {
          const fmtS = v => `<span class="mono ${v > 0 ? 'green' : v < 0 ? 'red' : 'muted'}">${v > 0 ? '+' : ''}${v}</span>`;
          const net = (h.goldScore || 0) + (h.cryptoScore || 0) + (h.indiaScore || 0);
          const sent = h.sentiment || (net >= 15 ? 'GOOD' : net <= -15 ? 'BAD' : 'NEUTRAL');
          const imp = h.impactLevel || (Math.max(Math.abs(h.goldScore || 0), Math.abs(h.cryptoScore || 0), Math.abs(h.indiaScore || 0)) >= 35 ? 'HIGH' : 'LOW');
          const isGood = sent === 'GOOD';
          const isBad = sent === 'BAD';
          const rowBorder = imp === 'HIGH'
            ? (isGood ? 'border-left:3px solid #10b981;background:rgba(16,185,129,0.06);' : isBad ? 'border-left:3px solid #f43f5e;background:rgba(244,63,94,0.06);' : '')
            : '';
          const impBadge = isGood
            ? `<span class="model-chip" style="color:#10b981;border-color:rgba(16,185,129,0.45);background:rgba(16,185,129,0.14);">▲ GOOD${imp === 'HIGH' ? ' · HIGH IMPACT' : ''}</span>`
            : isBad
              ? `<span class="model-chip" style="color:#f43f5e;border-color:rgba(244,63,94,0.45);background:rgba(244,63,94,0.14);">▼ BAD${imp === 'HIGH' ? ' · HIGH IMPACT' : ''}</span>`
              : `<span class="model-chip">${h.catalyst}</span>`;
          const titleHtml = h.link
            ? `<a href="${h.link}" target="_blank" rel="noopener" style="color:#e2e8f0;text-decoration:none;">${h.title}</a>`
            : h.title;
          const scopeBadge = h.scope === 'LOCAL'
            ? '<span class="model-chip" style="font-size:10px;margin-left:6px;color:#38bdf8;border-color:rgba(56,189,248,0.4);">LOCAL</span>'
            : '<span class="model-chip" style="font-size:10px;margin-left:6px;color:#a78bfa;border-color:rgba(167,139,250,0.4);">INTL</span>';
          return `
            <tr style="${rowBorder}">
              <td>${impBadge} <span class="muted" style="font-size:10px;margin-left:4px;">${isGood || isBad ? h.catalyst : ''}</span></td>
              <td>${titleHtml}${scopeBadge}</td>
              <td class="muted">${h.source}</td>
              <td>${fmtS(h.goldScore)}</td>
              <td>${fmtS(h.cryptoScore)}</td>
              <td>${fmtS(h.indiaScore)}</td>
            </tr>
          `;
        }).join('');
  }
}

async function loadMacroNews(refresh = false) {
  try {
    const snap = await fetchJson(`/api/news/macro${refresh ? '?refresh=true' : ''}`);
    renderMacroSnapshot(snap);
    await loadPreMarketStatus();
  } catch (err) {
    showToast(`News fetch failed: ${err.message}`);
  }
}

async function loadPreMarketStatus() {
  const bar = document.getElementById('premarket-sessions-bar');
  if (!bar) return;
  try {
    const st = await fetchJson('/api/predictions/premarket');
    bar.innerHTML = (st.sessions || []).map(s => {
      const timing = !s.isTradingDay
        ? 'Weekend'
        : s.minutesUntilOpen > 0
          ? `Opens in ${s.minutesUntilOpen}m`
          : 'Session open/passed';
      const badgeColor = s.inPreMarketWindow ? 'color:#fbbf24;border-color:rgba(251,191,36,0.5);' : '';
      const sentIcon = s.alreadyNotifiedToday ? ' ✅' : '';
      return `<span class="model-chip" style="${badgeColor}">${s.session.label}: <b>${timing}</b>${sentIcon}</span>`;
    }).join('');
  } catch (err) {
    console.warn('Pre-market status failed:', err.message);
  }
}

async function loadAgentPredictions(refresh = true) {
  const tbody = document.getElementById('predictions-tbody');
  const summaryEl = document.getElementById('pred-scope-summary');
  if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="empty-msg">Running 15-Agent Council + International & Local News predictions...</td></tr>';
  try {
    const report = await fetchJson(`/api/predictions?refresh=${refresh ? 'true' : 'false'}`);
    if (summaryEl) {
      summaryEl.textContent = `Regime: ${report.macroRegime} · Intl: ${report.internationalSummary.bias} (${report.internationalSummary.score}) · Local: ${report.localSummary.bias} (${report.localSummary.score})`;
    }
    if (tbody) {
      const rows = report.predictions || [];
      tbody.innerHTML = rows.length === 0
        ? '<tr><td colspan="8" class="empty-msg">No predictions generated.</td></tr>'
        : rows.map(p => {
            const dirCls = p.direction === 'BULLISH' ? 'green' : p.direction === 'BEARISH' ? 'red' : 'muted';
            const fmtNews = n => `<span class="mono ${n.score > 0 ? 'green' : n.score < 0 ? 'red' : 'muted'}">${n.bias} (${n.score > 0 ? '+' : ''}${n.score})</span>`;
            const priceTarget = `${p.currentPrice != null ? p.currentPrice : 'N/A'}${p.targetPrice != null ? ' → ' + p.targetPrice : ''}`;
            return `<tr>
              <td><strong>${p.symbol}</strong><br><span class="muted" style="font-size:10px;">${p.market}</span></td>
              <td class="${dirCls}"><strong>${p.direction}</strong></td>
              <td><span class="model-chip">${p.action}</span></td>
              <td class="mono">${p.confidence}%</td>
              <td class="mono">${priceTarget}</td>
              <td>${fmtNews(p.internationalNews)}</td>
              <td>${fmtNews(p.localNews)}</td>
              <td class="muted" style="font-size:11px;max-width:320px;">${p.agentConsensus?.topReasons?.[0] || p.summary}</td>
            </tr>`;
          }).join('');
    }
  } catch (err) {
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="empty-msg">Prediction failed: ${err.message}</td></tr>`;
  }
}

function switchView(viewId) {
  state.activeView = viewId;
  document.querySelectorAll('.rail-btn').forEach(b => b.classList.toggle('active', b.dataset.view === viewId));
  document.querySelectorAll('.view-pane').forEach(p => p.classList.toggle('active', p.id === `view-${viewId}`));

  if (viewId === 'terminal') setTimeout(resizeCharts, 50);
  if (viewId === 'brain') window.AetherBrain?.start();
  if (viewId === 'shell') window.AetherShell?.start();
  if (viewId === 'chat') window.AetherChat?.refreshContext();
  if (viewId === 'analytics') {
    void loadAnalystBriefing();
    void runStrategyArena();
    void runPerformanceAnalytics();
    void runLossAudit();
  }
  if (viewId === 'history') void loadTradeHistory();
  if (viewId === 'tvpro') renderTradingViewProWidget();
  if (viewId === 'orderflow') void ensureOrderflowScreenerLoaded();
  if (viewId === 'mtfagents') void loadAutonomousMtfAgents(false);
  if (viewId === 'india') window.IndiaIntel?.init();
  if (viewId === 'intelcenter') window.MarketIntelCenter?.init();
  if (viewId === 'dexshield' && !state.dexRadarLoaded) {
    state.dexRadarLoaded = true;
    void loadDexRadar();
  }
  if (viewId === 'news' && !state.newsLoaded) {
    state.newsLoaded = true;
    void loadMacroNews(false);
  }
  saveUiSession();
}

async function runLossAudit() {
  const btn = document.getElementById('btn-run-loss-audit');
  const badge = document.getElementById('loss-audit-badge');
  const summaryEl = document.getElementById('loss-audit-summary');
  const tbody = document.getElementById('loss-audit-tbody');
  if (!tbody) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Auditing...'; }
  try {
    const data = await fetchJson('/api/analytics/loss-audit');
    const a = data?.audit || {};
    const cb = a.causeBreakdown || {};
    if (badge) {
      badge.textContent = `${a.losingTrades ?? 0} LOSSES / ${a.totalTrades ?? 0} TRADES`;
      badge.className = `status-badge ${(a.expectancyR ?? 0) > 0 ? 'running' : ''}`;
    }
    if (summaryEl) {
      const rec = (a.recommendations || [])[0] || '';
      summaryEl.innerHTML = `
        <strong>Expectancy:</strong> ${(a.expectancyR ?? 0) >= 0 ? '+' : ''}${Number(a.expectancyR ?? 0).toFixed(2)}R ($${Number(a.expectancyUsd ?? 0).toFixed(2)}) |
        <strong>Cost Drag:</strong> $${Number(a.totalCostDrag ?? 0).toFixed(2)} |
        <strong>Late Chasing:</strong> ${cb.LATE_CHASING?.count ?? 0} |
        <strong>Stop Swept:</strong> ${cb.STOP_TOO_TIGHT_SWEPT?.count ?? 0} |
        <strong>Chop/Counter:</strong> ${cb.COUNTER_TREND_CHOP?.count ?? 0}
        ${rec ? `<div style="margin-top:4px;color:var(--amber,#f59e0b);">${rec}</div>` : ''}
      `;
    }
    const items = a.worstLosses || [];
    if (items.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" class="empty-msg">No losing trades recorded in current ledger.</td></tr>';
    } else {
      tbody.innerHTML = items.map(it => `
        <tr>
          <td class="mono">${it.symbol} <span class="muted">${it.timeframe}</span></td>
          <td>${it.strategyId}</td>
          <td>${it.session} / <span class="muted">${it.regime}</span></td>
          <td><span class="status-badge">${it.cause}</span></td>
          <td class="mono red">$${Number(it.netPnl).toFixed(2)} (${Number(it.rMultiple).toFixed(2)}R)</td>
          <td class="mono">$${Number(it.totalCost).toFixed(2)}</td>
          <td class="mono">+${Number(it.mfePercent).toFixed(2)}% / -${Number(it.maePercent).toFixed(2)}%</td>
          <td style="font-size:11px;">${it.diagnosis}</td>
        </tr>
      `).join('');
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-msg">Loss audit error: ${err.message}</td></tr>`;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '↻ Run Loss Autopsy'; }
  }
}

async function runPerformanceAnalytics() {
  const btn = document.getElementById('btn-run-perf');
  const badge = document.getElementById('perf-hurdle-badge');
  const tbody = document.getElementById('perf-tbody');
  if (!tbody) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Analyzing...'; }
  try {
    const data = await fetchJson('/api/analytics/performance');
    const r = data?.report || {};
    const ti = data?.tradeIntelligence || {};
    const rs = data?.riskState || {};
    const rows = [
      ['Total Closed Trades', `${r.totalTrades ?? 0} (${r.winningTrades ?? 0}W / ${r.losingTrades ?? 0}L)`],
      ['Win Rate', `${Number(r.winRate ?? 0).toFixed(2)}%`],
      ['Net PnL ($ / %)', `${(r.totalPnl ?? 0) >= 0 ? '+' : ''}$${Number(r.totalPnl ?? 0).toFixed(2)} (${Number(r.totalPnlPercent ?? 0).toFixed(2)}%)`],
      ['Profit Factor', `${r.profitFactor ?? 0}`],
      ['Sharpe / Sortino Ratio', `${r.sharpeRatio ?? 0} / ${r.sortinoRatio ?? 0}`],
      ['Calmar Ratio / Max Drawdown', `${r.calmarRatio ?? 0} / ${Number(r.maxDrawdownPercent ?? 0).toFixed(2)}%`],
      ['Expectancy / Trade', `$${Number(r.expectancy ?? 0).toFixed(2)}`],
      ['Avg Win / Avg Loss', `$${Number(r.avgWin ?? 0).toFixed(2)} / $${Number(r.avgLoss ?? 0).toFixed(2)}`],
      ['Total Fees + Slippage', `$${Number((r.totalFeesPaid ?? 0) + (r.totalSlippageCost ?? 0)).toFixed(2)}`],
      ['Daily PnL / Heat', `${(rs.dailyPnl ?? 0) >= 0 ? '+' : ''}$${Number(rs.dailyPnl ?? 0).toFixed(2)} / ${Number(rs.portfolioHeatPercent ?? 0).toFixed(2)}%`],
      ['Orders / Rejected Setups', `${data?.ordersCount ?? 0} / ${data?.rejectionsCount ?? 0}`],
      ['Tracked Agent Intelligence', `${ti.totalEvaluated ?? 0} decisions logged`]
    ];
    tbody.innerHTML = rows.map(([k, v]) => `<tr><td><strong>${k}</strong></td><td class="mono">${v}</td></tr>`).join('');
    if (badge) {
      const healthy = (r.profitFactor ?? 0) >= 1.1 && (r.maxDrawdownPercent ?? 0) < 15;
      badge.textContent = (r.totalTrades ?? 0) === 0 ? 'NO TRADES' : healthy ? 'HEALTHY' : 'REVIEW';
      badge.className = `status-badge ${healthy && (r.totalTrades ?? 0) > 0 ? 'running' : ''}`;
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="2" class="empty-msg">Performance error: ${err.message}</td></tr>`;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '▶ Run Performance'; }
  }
}

async function loadAnalystBriefing() {
  const box = document.getElementById('ai-analyst-box');
  if (!box) return;
  box.innerHTML = '<div class="muted">Synthesizing market intelligence &amp; execution audit...</div>';
  try {
    const b = await fetchJson(`/api/analyst/briefing?symbol=${encodeURIComponent(state.symbol)}`);
    const recs = (b.parameterRecommendations || []).map(r =>
      `<li><strong>${r.parameter}</strong>: ${r.currentValue} → <span class="green">${r.recommendedValue}</span> — ${r.rationale}</li>`
    ).join('') || '<li>No parameter adjustments needed right now.</li>';
    const mistakes = (b.recurringMistakes || []).map(m => `<li>${m}</li>`).join('');
    box.innerHTML = `
      <div><h4>Market Intelligence (${b.mode})</h4><div>${b.marketSummary}</div></div>
      <div><h4>Signal / Entry Audit</h4><div>${b.entryExplanation}</div></div>
      <div><h4>Rejection Diagnostics</h4><div>${b.rejectionExplanation}</div></div>
      <div><h4>Recurring Diagnostics</h4><ul style="padding-left:16px;">${mistakes}</ul></div>
      <div><h4>Bounded Parameter Suggestions</h4><ul style="padding-left:16px;">${recs}</ul></div>
      ${b.llmNarrative ? `<div><h4>LLM Synthesis</h4><div class="muted">${b.llmNarrative}</div></div>` : ''}
      <div class="muted" style="font-size:10px;">${b.disclaimer}</div>
    `;
  } catch (err) {
    box.innerHTML = `<div class="red">Analyst error: ${err.message}</div>`;
  }
}

async function runWalkForwardOptimize() {
  const btn = document.getElementById('btn-run-optimize');
  const badge = document.getElementById('wf-hurdle-badge');
  const tbody = document.getElementById('wf-tbody');
  if (btn) { btn.disabled = true; btn.textContent = 'Optimizing IS→OOS...'; }
  try {
    const res = await fetchJson('/api/backtest/optimize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: state.symbol,
        timeframe: state.timeframe,
        strategy: state.strategy,
        limit: 600,
        folds: 4,
        settings: getSettingsFromUI()
      })
    });
    const wf = res.walkForward;
    if (badge && wf) {
      badge.textContent = wf.passedQuantHurdle ? `IS→OOS PASS (PF ${wf.avgProfitFactor})` : `IS→OOS REVIEW (PF ${wf.avgProfitFactor})`;
      badge.className = `status-badge ${wf.passedQuantHurdle ? 'running' : ''}`;
    }
    if (tbody && wf?.folds) {
      tbody.innerHTML = wf.folds.map(f => `
        <tr>
          <td class="mono">OOS #${f.fold}</td>
          <td class="mono">${f.candlesCount}</td>
          <td class="mono">${f.totalTrades}</td>
          <td class="mono">${f.winRate}%</td>
          <td class="mono">${f.profitFactor}</td>
          <td class="mono">${f.sharpeRatio}</td>
          <td class="mono red">${f.maxDrawdownPercent}%</td>
          <td class="mono ${f.totalPnlPercent >= 0 ? 'green' : 'red'}">${f.totalPnlPercent >= 0 ? '+' : ''}${f.totalPnlPercent}%</td>
        </tr>
      `).join('');
    }
    const arena = res.comparison;
    if (arena?.recommendedStrategyName) {
      renderArenaReport(arena);
      showToast(`IS→OOS done · Top Arena Model: ${arena.recommendedStrategyName}`);
    }
  } catch (err) {
    showToast(`Optimization failed: ${err.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '⚡ Run IS/OOS Optimize + Arena'; }
  }
}

async function runWalkForwardCV() {
  const btn = document.getElementById('btn-run-walkforward');
  const badge = document.getElementById('wf-hurdle-badge');
  const tbody = document.getElementById('wf-tbody');
  if (btn) { btn.disabled = true; btn.textContent = 'Validating...'; }
  try {
    const res = await fetchJson('/api/backtest/walkforward', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: state.symbol,
        timeframe: state.timeframe,
        strategy: state.strategy,
        limit: 600,
        folds: 4,
        settings: getSettingsFromUI()
      })
    });
    if (badge) {
      badge.textContent = res.passedQuantHurdle ? 'PASS HURDLE' : 'FAIL HURDLE';
      badge.className = `status-badge ${res.passedQuantHurdle ? 'running' : ''}`;
    }
    tbody.innerHTML = res.folds.map(f => `
      <tr>
        <td class="mono">Fold ${f.fold}</td>
        <td class="mono">${f.candlesCount}</td>
        <td class="mono">${f.totalTrades}</td>
        <td class="mono">${f.winRate.toFixed(1)}%</td>
        <td class="mono">${f.profitFactor}</td>
        <td class="mono">${f.sharpeRatio}</td>
        <td class="mono">${f.maxDrawdownPercent.toFixed(2)}%</td>
        <td class="mono ${f.totalPnlPercent >= 0 ? 'green' : 'red'}">${f.totalPnlPercent >= 0 ? '+' : ''}${f.totalPnlPercent.toFixed(2)}%</td>
      </tr>
    `).join('');
    showToast(`Walk-Forward Avg Return: ${res.avgReturnPercent}% | Avg Sharpe: ${res.avgSharpeRatio}`);
  } catch (err) {
    showToast(`Walk-forward failed: ${err.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '▶ Run Walk-Forward CV'; }
  }
}

let lastArenaWinnerId = null;

function renderArenaReport(arena) {
  if (!arena) return;
  lastArenaWinnerId = arena.recommendedStrategyId || null;
  const regimeBadge = document.getElementById('arena-regime-badge');
  const winnerBadge = document.getElementById('arena-winner-badge');
  const tbody = document.getElementById('arena-tbody');
  if (regimeBadge) regimeBadge.textContent = arena.regime || 'UNKNOWN';
  if (winnerBadge) winnerBadge.textContent = `TOP: ${arena.recommendedStrategyName || arena.recommendedStrategyId || '—'}`;
  if (!tbody) return;
  if (!arena.rankings || arena.rankings.length === 0) {
    tbody.innerHTML = '<tr><td colspan="10" class="empty-msg">No strategy rankings available.</td></tr>';
    return;
  }
  tbody.innerHTML = arena.rankings.map(r => `
    <tr>
      <td class="mono">#${r.rank}</td>
      <td><strong>${r.strategyName}</strong></td>
      <td class="mono ${r.arenaScore >= 0 ? 'green' : 'red'}">${r.arenaScore}</td>
      <td class="mono ${r.totalPnlPercent >= 0 ? 'green' : 'red'}">${r.totalPnlPercent >= 0 ? '+' : ''}${r.totalPnlPercent}%</td>
      <td class="mono">${r.winRate}%</td>
      <td class="mono">${r.profitFactor}</td>
      <td class="mono">${r.sharpeRatio}</td>
      <td class="mono red">${r.maxDrawdownPercent}%</td>
      <td class="mono">${r.totalTrades}</td>
      <td><button class="chip-btn" onclick="activateStrategyFromArena('${r.strategyId}')">Activate</button></td>
    </tr>
  `).join('');
}

async function runStrategyArena() {
  const btn = document.getElementById('btn-run-arena');
  const tbody = document.getElementById('arena-tbody');
  if (btn) { btn.disabled = true; btn.textContent = 'Ranking...'; }
  if (tbody) tbody.innerHTML = '<tr><td colspan="10" class="empty-msg">Benchmarking all 6 strategies...</td></tr>';
  try {
    const arena = await fetchJson('/api/backtest/arena', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: state.symbol,
        timeframe: state.timeframe,
        limit: 350,
        settings: getSettingsFromUI()
      })
    });
    renderArenaReport(arena);
  } catch (err) {
    if (tbody) tbody.innerHTML = `<tr><td colspan="10" class="empty-msg">Arena error: ${err.message}</td></tr>`;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🏆 Run Arena'; }
  }
}

async function activateStrategyFromArena(strategyId) {
  if (!strategyId) return;
  state.strategy = strategyId;
  const sel = document.getElementById('strategy-select');
  if (sel) sel.value = strategyId;
  try {
    const w = await fetchJson('/api/worker/configure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ strategyId })
    });
    renderWorkerState(w);
    saveUiSession();
    void loadMarket();
    showToast(`Activated strategy: ${w.strategyName || strategyId}`);
  } catch (err) {
    showToast(`Failed to activate strategy: ${err.message}`);
  }
}

window.activateStrategyFromArena = activateStrategyFromArena;

function fmtUsdCompact(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return 'N/A';
  const v = Number(n);
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  if (v >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toPrecision(4)}`;
}

async function scanDexToken(mintInput) {
  const inputEl = document.getElementById('dex-mint-input');
  const mint = (mintInput || inputEl?.value || '').trim();
  if (!mint) {
    showToast('Enter a Solana token mint address');
    return;
  }
  if (inputEl && mintInput) inputEl.value = mint;

  const btn = document.getElementById('btn-dex-scan');
  if (btn) { btn.disabled = true; btn.textContent = 'Scanning...'; }

  try {
    const r = await fetchJson(`/api/dex/analyze?mint=${encodeURIComponent(mint)}`);
    document.getElementById('dex-token-title').textContent = `${r.symbol} · ${r.name}`;
    document.getElementById('dex-safety-score').textContent = `${r.score} / 100`;
    const badge = document.getElementById('dex-verdict-badge');
    const bandText = r.verdictBand ? `${r.verdictBand}${r.partial ? ' · PARTIAL' : ''}` : r.verdict;
    badge.textContent = bandText;
    badge.className = `dex-verdict-pill ${r.verdict}`;

    const guardMsg = r.tradeAllowed
      ? `Trade Guard: ALLOW (${bandText}) — No critical contract or liquidity red flags detected.`
      : `Trade Guard: BLOCKED (${bandText}) — ${r.guardReason || 'Risk thresholds exceeded'}`;
    document.getElementById('dex-guard-status').textContent = guardMsg;

    window.drawQuantVerdictDial?.(document.getElementById('dex-verdict-dial'), r.score, r.verdictBand || r.verdict);
    const partsEl = document.getElementById('dex-part-bars');
    if (partsEl && r.partScores) {
      const pRows = [
        { label: 'Contract Safety', val: r.partScores.contractSafety ?? 0, max: 35 },
        { label: 'Liquidity Depth', val: r.partScores.liquidityDepth ?? 0, max: 25 },
        { label: 'Holder Distribution', val: r.partScores.holderDistribution ?? 0, max: 25 },
        { label: 'Sell Impact Safety', val: r.partScores.sellImpactSafety ?? 0, max: 15 }
      ];
      partsEl.innerHTML = pRows.map(pr => {
        const pct = Math.min(100, Math.round((pr.val / pr.max) * 100));
        const col = pct >= 70 ? '#10b981' : pct >= 40 ? '#38bdf8' : '#ef4444';
        return `<div class="qo-bar-row">
          <span class="qo-bar-label">${pr.label}</span>
          <div class="qo-bar-track"><div class="qo-bar-fill" style="width:${pct}%;background:${col};"></div></div>
          <span class="qo-bar-val">${pr.val} / ${pr.max}</span>
        </div>`;
      }).join('');
    }
    const dexFlagsEl = document.getElementById('dex-flags-list');
    if (dexFlagsEl) {
      const rf = (r.redFlags || []).map(f => `<div class="qo-flag-box">RED FLAG · ${f}</div>`);
      const cp = (r.caps || []).map(c => `<div class="qo-flag-box cap">CAP · ${c}</div>`);
      dexFlagsEl.innerHTML = rf.length || cp.length
        ? [...rf, ...cp].join('')
        : '<div class="qo-flag-box pass">ALL CLEAR · No contract or distribution red flags.</div>';
    }
    const dexScenEl = document.getElementById('dex-scenario-box');
    if (dexScenEl) {
      dexScenEl.style.display = 'block';
      dexScenEl.innerHTML = `<strong>SCENARIO, NOT A FORECAST</strong> ${r.sellImpactEstimate?.scenarioSummary || 'Sell impact simulation unavailable.'}`;
    }

    document.getElementById('dex-liq').textContent = fmtUsdCompact(r.market.liquidityTotalUsd);
    document.getElementById('dex-vol').textContent = fmtUsdCompact(r.market.volume24hUsd);
    document.getElementById('dex-mcap').textContent = fmtUsdCompact(r.market.marketCapUsd);
    document.getElementById('dex-fdv').textContent = fmtUsdCompact(r.market.fdvUsd);
    document.getElementById('dex-imp1').textContent = `-${r.sellImpactEstimate.topHolderDropPct}%`;
    document.getElementById('dex-flow').textContent = r.market.buyPressure5mPct !== null ? `${r.market.buyPressure5mPct}% Buys` : 'N/A';

    const checksEl = document.getElementById('dex-checks-list');
    checksEl.innerHTML = r.checks.map(c => `
      <div class="dex-check-item ${c.status}">
        <strong>${c.name}</strong>
        <span class="muted">${c.detail}</span>
      </div>
    `).join('');

    const poolsBody = document.getElementById('dex-pools-tbody');
    poolsBody.innerHTML = r.market.pools.length === 0
      ? '<tr><td colspan="6" class="empty-msg">No DEX pools indexed for this mint.</td></tr>'
      : r.market.pools.slice(0, 8).map(p => `
        <tr>
          <td><strong>${p.dexId || 'dex'}</strong></td>
          <td class="mono">${p.quoteSymbol || 'SOL'}</td>
          <td class="mono">${fmtUsdCompact(p.priceUsd)}</td>
          <td class="mono">${fmtUsdCompact(p.liquidityUsd)}</td>
          <td class="mono">${fmtUsdCompact(p.volume24hUsd)}</td>
          <td class="muted">${p.source}</td>
        </tr>
      `).join('');

    const holdersBody = document.getElementById('dex-holders-tbody');
    const holders = r.onChain.topHolders || [];
    holdersBody.innerHTML = holders.length === 0
      ? `<tr><td colspan="4" class="empty-msg">${r.onChain.rpcError || 'Holder list unavailable'}</td></tr>`
      : holders.slice(0, 12).map((h, i) => `
        <tr>
          <td class="mono">#${i + 1}</td>
          <td class="mono">${(h.owner || h.tokenAccount).slice(0, 6)}...${(h.owner || h.tokenAccount).slice(-4)}</td>
          <td class="mono">${(h.shareOfSupply * 100).toFixed(2)}%</td>
          <td>${h.isInfraPool ? `<span class="model-chip">${h.infraLabel}</span>` : '<span class="muted">Wallet</span>'}</td>
        </tr>
      `).join('');
  } catch (err) {
    showToast(`DEX scan failed: ${err.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🛡️ Scan Token'; }
  }
}

window.scanDexToken = scanDexToken;
window.switchAppView = switchView;
window.openDexFromBrain = function openDexFromBrain(mint) {
  switchView('dexshield');
  void scanDexToken(mint);
};

async function loadDexRadar() {
  const tbody = document.getElementById('dex-radar-tbody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="7" class="empty-msg">Fetching live Solana DEX radar...</td></tr>';
  try {
    const res = await fetchJson('/api/dex/radar?limit=14');
    if (!res.tokens || res.tokens.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty-msg">No live radar tokens returned right now.</td></tr>';
      return;
    }
    tbody.innerHTML = res.tokens.map(t => `
      <tr>
        <td><strong>${t.symbol}</strong> <span class="muted">${t.dexId}</span></td>
        <td class="mono">${fmtUsdCompact(t.priceUsd)}</td>
        <td class="mono">${fmtUsdCompact(t.liquidityUsd)}</td>
        <td class="mono">${fmtUsdCompact(t.volume24hUsd)}</td>
        <td class="mono ${(t.priceChange5m || 0) >= 0 ? 'green' : 'red'}">${t.priceChange5m !== null ? `${t.priceChange5m >= 0 ? '+' : ''}${t.priceChange5m.toFixed(1)}%` : '—'}</td>
        <td class="mono">${t.buys5m}/${t.sells5m}</td>
        <td><button class="chip-btn" onclick="scanDexToken('${t.mint}')">Scan</button></td>
      </tr>
    `).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-msg">Radar error: ${err.message}</td></tr>`;
  }
}

function renderGoalProgress(equity, targetEquity = 100000) {
  const bar = document.getElementById('goal-progress-bar');
  const txt = document.getElementById('goal-progress-text');
  const pct = Math.min(100, Math.max(0, (Number(equity || 0) / targetEquity) * 100));
  if (bar) bar.style.width = `${pct.toFixed(1)}%`;
  if (txt) txt.textContent = `${pct.toFixed(1)}% of $${targetEquity.toLocaleString()}`;
}

window.closeSpecificPosition = async function closeSpecificPosition(symbol) {
  const res = await fetchJson('/api/webhook/tradingview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbol, action: 'CLOSE', timeframe: state.timeframe })
  });
  renderWorkerState(res.workerState);
  showToast(`Closed position on ${symbol}`);
};

function renderPositionCard(position, unrealizedPnl, unrealizedPnlPercent, markPrice, positions, priceBySymbol) {
  const posBox = document.getElementById('position-box');
  if (!posBox) return;
  const list = Array.isArray(positions) && positions.length > 0
    ? positions
    : (position ? [position] : []);

  if (list.length === 0) {
    posBox.innerHTML = `<div class="empty-msg">Flat across all assets — Scanning 10 markets...</div>`;
    return;
  }

  const totalUnr = Number(unrealizedPnl || 0);
  const totalPct = Number(unrealizedPnlPercent || 0);
  const totalCls = totalUnr >= 0 ? 'green' : 'red';
  const totalHeader = `
    <div style="display:flex;justify-content:space-between;align-items:center;padding-bottom:6px;margin-bottom:4px;border-bottom:1px solid rgba(255,255,255,0.1);">
      <span class="muted" style="font-weight:700;">ACTIVE POSITIONS (${list.length})</span>
      <strong class="mono ${totalCls}">${totalUnr >= 0 ? '+' : ''}$${totalUnr.toFixed(2)} (${totalPct >= 0 ? '+' : ''}${totalPct.toFixed(2)}%)</strong>
    </div>
  `;

  posBox.innerHTML = totalHeader + list.map(p => {
    const side = p.side || 'LONG';
    const cs = curSign(p.symbol);
    const mark = (priceBySymbol && priceBySymbol[p.symbol]) || (p.symbol === state.symbol ? markPrice : null) || p.entryPrice;
    const pnl = side === 'LONG' ? (mark - p.entryPrice) * p.amount : (p.entryPrice - mark) * p.amount;
    const pct = p.entryPrice > 0
      ? (side === 'LONG' ? ((mark - p.entryPrice) / p.entryPrice) * 100 : ((p.entryPrice - mark) / p.entryPrice) * 100)
      : 0;
    const pnlSign = pnl >= 0 ? '+' : '';
    const pctSign = pct >= 0 ? '+' : '';
    const cls = pnl >= 0 ? 'green' : 'red';
    return `
      <div style="padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.06);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
          <span style="cursor:pointer;" onclick="selectScannedAsset('${p.symbol}')" title="View ${p.symbol} chart"><span class="signal-tag ${side === 'LONG' ? 'buy' : 'sell'}">${side}</span> <strong>${p.symbol}</strong></span>
          <strong class="mono ${cls}">${pnlSign}$${pnl.toFixed(2)} (${pctSign}${pct.toFixed(2)}%)</strong>
        </div>
        <div class="muted mono" style="display:flex;justify-content:space-between;align-items:center;">
          <span>Entry ${cs}${p.entryPrice.toFixed(2)} → ${cs}${Number(mark).toFixed(2)}</span>
          <button class="chip-btn" style="padding:1px 6px;font-size:10px;" onclick="closeSpecificPosition('${p.symbol}')">Close</button>
        </div>
        <div class="muted mono">SL: ${cs}${(p.stopLoss || 0).toFixed(2)} · TP: ${cs}${(p.takeProfit || 0).toFixed(2)}</div>
      </div>
    `;
  }).join('');
}

function renderWorkerState(w) {
  const badge = document.getElementById('worker-badge');
  badge.textContent = w.running ? 'RUNNING' : 'STOPPED';
  badge.className = `status-badge ${w.running ? 'running' : ''}`;

  const headerPill = document.getElementById('header-bot-pill');
  headerPill.classList.toggle('active', w.running);
  document.getElementById('header-bot-text').textContent = w.running ? `LIVE · ${w.symbol}` : 'STANDBY';

  document.getElementById('btn-worker-start').disabled = w.running;
  document.getElementById('btn-worker-stop').disabled = !w.running;
  const rotateChk = document.getElementById('worker-auto-rotate');
  if (rotateChk && w.autoRotateMarkets !== undefined) rotateChk.checked = Boolean(w.autoRotateMarkets);
  const newsChk = document.getElementById('worker-news-enabled');
  if (newsChk && w.newsTradingEnabled !== undefined) newsChk.checked = Boolean(w.newsTradingEnabled);
  const arenaChk = document.getElementById('arena-auto-select');
  if (arenaChk && w.autoSelectStrategy !== undefined) arenaChk.checked = Boolean(w.autoSelectStrategy);
  const breakerBtn = document.getElementById('btn-worker-reset-breaker');
  if (breakerBtn) breakerBtn.style.display = w.circuitBreakerTriggered ? 'block' : 'none';
  document.getElementById('worker-strategy-label').textContent = w.strategyName;

  document.getElementById('worker-cash').textContent = `$${w.cashBalance.toFixed(2)}`;
  const realEl = document.getElementById('worker-realized');
  const realPnl = w.realizedPnl || 0;
  realEl.textContent = `${realPnl >= 0 ? '+' : ''}$${realPnl.toFixed(2)}`;
  realEl.className = realPnl >= 0 ? 'green' : 'red';

  document.getElementById('metric-equity').textContent = `$${w.equity.toFixed(2)}`;
  document.getElementById('metric-winrate').textContent = `WR: ${(w.winRate || 0).toFixed(1)}% (${(w.trades || []).length}t)`;

  const unrEl = document.getElementById('metric-unrealized');
  unrEl.textContent = `Unrealized: ${w.unrealizedPnl >= 0 ? '+' : ''}$${w.unrealizedPnl.toFixed(2)} (${(w.unrealizedPnlPercent || 0) >= 0 ? '+' : ''}${(w.unrealizedPnlPercent || 0).toFixed(2)}%)`;
  unrEl.className = `kpi-sub mono ${w.unrealizedPnl >= 0 ? 'green' : 'red'}`;

  state.activePosition = (w.positions || []).find(p => p.symbol === state.symbol) || (w.position?.symbol === state.symbol ? w.position : null);
  renderGoalProgress(w.equity, w.targetEquity || 100000);
  renderPositionCard(w.position, w.unrealizedPnl, w.unrealizedPnlPercent || 0, w.lastPrice, w.positions, w.priceBySymbol);
  updateDynamicChartLines(state.lastDiagnostics, state.lastSignal, state.activePosition);

  const rs = w.riskState;
  const rc = w.riskConfig;
  if (rs) {
    const dpEl = document.getElementById('risk-daily-pnl');
    if (dpEl) {
      dpEl.textContent = `${rs.dailyPnl >= 0 ? '+' : ''}$${rs.dailyPnl.toFixed(2)} (${rs.dailyPnlPercent.toFixed(2)}%)`;
      dpEl.className = rs.dailyPnl >= 0 ? 'green' : 'red';
    }
    const heatEl = document.getElementById('risk-heat');
    if (heatEl) heatEl.textContent = `${rs.portfolioHeatPercent.toFixed(1)}% / ${rc?.maxPortfolioHeatPercent ?? 3.0}%`;
    const dtEl = document.getElementById('risk-daily-trades');
    if (dtEl) dtEl.textContent = `${rs.dailyTradesCount} / ${rc?.maxDailyTrades ?? 12}`;
    const clEl = document.getElementById('risk-consec-loss');
    if (clEl) clEl.textContent = `${rs.consecutiveLosses} / ${rc?.maxConsecutiveLosses ?? 3}`;
  }
  const pauseBtn = document.getElementById('btn-worker-pause');
  if (pauseBtn) pauseBtn.textContent = w.paused ? '▶ Resume' : '⏸ Pause';

  const paperTradesEl = document.getElementById('paper-trades-list');
  const trades = w.trades || [];
  const countBadge = document.getElementById('sidebar-trades-count');
  if (countBadge) countBadge.textContent = String(trades.length);

  if (paperTradesEl) {
    if (trades.length === 0) {
      paperTradesEl.innerHTML = '<div class="empty-msg">No closed paper trades yet</div>';
    } else {
      paperTradesEl.innerHTML = trades
        .slice(0, 15)
        .map(t => {
          const side = t.type || 'LONG';
          const sym = t.symbol || w.symbol || 'XAU/USD';
          const cs = curSign(sym);
          const pnlCls = t.pnl >= 0 ? 'green' : 'red';
          return `
            <div class="feed-item ${t.pnl >= 0 ? 'TRADE' : 'ERROR'}">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                <span><span class="signal-tag ${side === 'LONG' ? 'buy' : 'sell'}">${side}</span> <strong>${sym}</strong></span>
                <strong class="mono ${pnlCls}">${t.pnl >= 0 ? '+' : ''}$${t.pnl.toFixed(2)} (${t.pnlPercent >= 0 ? '+' : ''}${t.pnlPercent.toFixed(2)}%)</strong>
              </div>
              <div class="mono muted" style="display:flex;justify-content:space-between;font-size:10px;margin-top:2px;">
                <span>${cs}${t.entryPrice.toFixed(2)} → ${cs}${t.exitPrice.toFixed(2)}</span>
                <span>${fmtTradeTime(t.entryTime)} → ${fmtTradeTime(t.exitTime)}</span>
              </div>
              <div class="muted" style="font-size:10px;margin-top:1px;">${t.exitReason}</div>
            </div>
          `;
        })
        .join('');
    }
  }

  if (trades.length !== state.lastRenderedTradeCount) {
    state.lastRenderedTradeCount = trades.length;
    if (state.activeView === 'history') void loadTradeHistory();
  }

  const logsEl = document.getElementById('worker-logs');
  logsEl.innerHTML = (w.logs || [])
    .slice(0, 18)
    .map(log => {
      const time = new Date(log.timestamp).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
      return `<div class="feed-item ${log.level}"><span class="mono muted">[${time}]</span> ${log.message}</div>`;
    })
    .join('');
}

async function refreshWorkerStatus() {
  try {
    const w = await fetchJson('/api/worker/status');
    renderWorkerState(w);
  } catch {
    // Ignore transient poll errors
  }
}

async function loadTradeHistory() {
  try {
    const symbol = document.getElementById('hist-filter-asset')?.value || 'ALL';
    const side = document.getElementById('hist-filter-side')?.value || 'ALL';
    const outcome = document.getElementById('hist-filter-outcome')?.value || 'ALL';
    const q = new URLSearchParams();
    if (symbol && symbol !== 'ALL') q.set('symbol', symbol);
    if (side && side !== 'ALL') q.set('side', side);
    if (outcome && outcome !== 'ALL') q.set('outcome', outcome);
    const data = await fetchJson(`/api/worker/history?${q.toString()}`);
    state.lastTradeHistoryData = data;
    renderTradeHistory(data);
  } catch (err) {
    showToast(`Failed to load trade history: ${err.message}`);
  }
}

function renderTradeHistory(data) {
  if (!data) return;
  const s = data.summary || {};
  const assetSel = document.getElementById('hist-filter-asset');
  if (assetSel) {
    const prev = assetSel.value || 'ALL';
    const symbols = Object.keys(s.byAsset || {}).sort();
    assetSel.innerHTML = ['<option value="ALL">All Assets</option>', ...symbols.map(sym => `<option value="${sym}">${sym}</option>`)].join('');
    assetSel.value = symbols.includes(prev) ? prev : 'ALL';
  }

  const searchQ = (document.getElementById('hist-search')?.value || '').trim().toLowerCase();
  const filteredTrades = (data.trades || []).filter(t => {
    if (!searchQ) return true;
    const hay = `${t.symbol || ''} ${t.type || ''} ${t.exitReason || ''}`.toLowerCase();
    return hay.includes(searchQ);
  });

  const pnlEl = document.getElementById('hist-total-pnl');
  if (pnlEl) {
    const val = Number(s.totalRealizedPnl || 0);
    pnlEl.textContent = `${val >= 0 ? '+' : ''}$${val.toFixed(2)}`;
    pnlEl.className = `big-stat mono ${val >= 0 ? 'green' : 'red'}`;
  }
  const wrEl = document.getElementById('hist-winrate');
  if (wrEl) wrEl.textContent = `${Number(s.winRate || 0).toFixed(1)}% (${s.wins || 0}W/${s.losses || 0}L)`;
  const pfEl = document.getElementById('hist-pf');
  if (pfEl) pfEl.textContent = s.profitFactor !== undefined ? String(s.profitFactor) : '0';
  const bestEl = document.getElementById('hist-best');
  if (bestEl) bestEl.textContent = `+$${Number(s.bestTrade || 0).toFixed(2)}`;
  const worstEl = document.getElementById('hist-worst');
  if (worstEl) worstEl.textContent = `${Number(s.worstTrade || 0) >= 0 ? '+' : ''}$${Number(s.worstTrade || 0).toFixed(2)}`;
  const feesEl = document.getElementById('hist-fees');
  if (feesEl) feesEl.textContent = `$${Number(s.totalFeesPaid || 0).toFixed(2)}`;

  const breakdownEl = document.getElementById('hist-asset-breakdown');
  if (breakdownEl) {
    const entries = Object.entries(s.byAsset || {});
    if (entries.length === 0) {
      breakdownEl.innerHTML = '<div class="empty-msg">No closed trades recorded yet.</div>';
    } else {
      breakdownEl.innerHTML = entries
        .sort((a, b) => b[1].pnl - a[1].pnl)
        .map(([sym, st]) => {
          const cls = st.pnl >= 0 ? 'green' : 'red';
          const wr = st.trades > 0 ? ((st.wins / st.trades) * 100).toFixed(0) : '0';
          return `
            <div class="asset-perf-pill" style="cursor:pointer;" onclick="document.getElementById('hist-filter-asset').value='${sym}';loadTradeHistory();">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
                <strong>${sym}</strong>
                <strong class="mono ${cls}">${st.pnl >= 0 ? '+' : ''}$${st.pnl.toFixed(2)}</strong>
              </div>
              <div class="muted mono" style="font-size:11px;margin-top:3px;">${st.trades} trades · ${st.wins}W/${st.losses}L (${wr}% WR)</div>
            </div>
          `;
        })
        .join('');
    }
  }

  const countEl = document.getElementById('hist-count');
  if (countEl) countEl.textContent = String(filteredTrades.length);

  const tbody = document.getElementById('hist-tbody');
  if (tbody) {
    if (filteredTrades.length === 0) {
      tbody.innerHTML = '<tr><td colspan="11" class="empty-msg">No closed trades match the current filters.</td></tr>';
    } else {
      tbody.innerHTML = filteredTrades.map((t, idx) => {
        const side = t.type || 'LONG';
        const sym = t.symbol || 'XAU/USD';
        const cs = curSign(sym);
        const cls = t.pnl >= 0 ? 'green' : 'red';
        return `
          <tr>
            <td class="mono muted">${filteredTrades.length - idx}</td>
            <td><strong style="cursor:pointer;" onclick="selectScannedAsset('${sym}');switchView('terminal');">${sym}</strong></td>
            <td><span class="signal-tag ${side === 'LONG' ? 'buy' : 'sell'}">${side}</span></td>
            <td class="mono" style="font-size:11px;">${fmtTradeTime(t.entryTime)}</td>
            <td class="mono" style="font-size:11px;">${fmtTradeTime(t.exitTime)}</td>
            <td class="mono muted">${fmtTradeDuration(t.entryTime, t.exitTime)}</td>
            <td class="mono">${cs}${Number(t.entryPrice || 0).toFixed(2)} → ${cs}${Number(t.exitPrice || 0).toFixed(2)}</td>
            <td class="mono">${Number(t.amount || 0).toFixed(4)}</td>
            <td class="mono muted">$${Number(t.feesPaid || 0).toFixed(2)}</td>
            <td class="mono ${cls}"><strong>${t.pnl >= 0 ? '+' : ''}$${Number(t.pnl || 0).toFixed(2)}</strong> <span style="font-size:11px;">(${t.pnlPercent >= 0 ? '+' : ''}${Number(t.pnlPercent || 0).toFixed(2)}%)</span></td>
            <td class="muted">${t.exitReason || '—'}</td>
          </tr>
        `;
      }).join('');
    }
  }
}

function exportTradeHistoryCsv() {
  const trades = state.lastTradeHistoryData?.trades || [];
  if (trades.length === 0) return showToast('No closed trades to export yet');
  const header = ['Id', 'Asset', 'Position', 'EntryTimeISO', 'ExitTimeISO', 'Duration', 'EntryPrice', 'ExitPrice', 'Qty', 'FeesUSD', 'NetPnlUSD', 'PnlPct', 'ExitReason'];
  const rows = trades.map(t => [
    t.id || '',
    t.symbol || '',
    t.type || 'LONG',
    t.entryTime ? new Date(t.entryTime).toISOString() : '',
    t.exitTime ? new Date(t.exitTime).toISOString() : '',
    fmtTradeDuration(t.entryTime, t.exitTime),
    t.entryPrice ?? '',
    t.exitPrice ?? '',
    t.amount ?? '',
    t.feesPaid ?? 0,
    t.pnl ?? 0,
    t.pnlPercent ?? 0,
    `"${String(t.exitReason || '').replace(/"/g, '""')}"`
  ]);
  const csv = [header.join(','), ...rows.map(r => r.join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `aetherquant-trade-history-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast(`Exported ${trades.length} trades to CSV`);
}

function bindEvents() {
  document.querySelectorAll('.rail-btn').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  document.querySelectorAll('[data-collapse-target]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const id = btn.dataset.collapseTarget;
      const targetEl = document.querySelector(`[data-collapse-id="${id}"]`);
      if (!targetEl) return;
      const collapsed = targetEl.classList.toggle('is-collapsed');
      btn.textContent = collapsed ? '▸' : '▾';
      saveUiSession();
      if (!collapsed && (id === 'osc-chart' || id === 'eq-chart')) {
        setTimeout(resizeCharts, 50);
      }
    });
  });

  document.getElementById('btn-toggle-kpi')?.addEventListener('click', () => {
    const kpiEl = document.getElementById('kpi-ribbon');
    const kpiBtn = document.getElementById('btn-toggle-kpi');
    if (!kpiEl) return;
    const collapsed = kpiEl.classList.toggle('is-collapsed');
    if (kpiBtn) kpiBtn.textContent = collapsed ? '▸ KPIs' : '▾ KPIs';
    saveUiSession();
  });

  document.getElementById('btn-open-history-tab')?.addEventListener('click', () => switchView('history'));
  document.getElementById('hist-filter-asset')?.addEventListener('change', () => void loadTradeHistory());
  document.getElementById('hist-filter-side')?.addEventListener('change', () => void loadTradeHistory());
  document.getElementById('hist-filter-outcome')?.addEventListener('change', () => void loadTradeHistory());
  document.getElementById('hist-search')?.addEventListener('input', () => renderTradeHistory(state.lastTradeHistoryData));
  document.getElementById('btn-refresh-history')?.addEventListener('click', () => void loadTradeHistory());
  document.getElementById('btn-export-history')?.addEventListener('click', exportTradeHistoryCsv);

  document.querySelectorAll('#asset-pills .asset-pill').forEach(btn => {
    btn.addEventListener('click', async () => {
      state.symbol = btn.dataset.sym;
      syncAssetPills();
      if (!['terminal', 'tvpro', 'orderflow', 'backtest'].includes(state.activeView)) {
        switchView('terminal');
      }
      saveUiSession();
      const jobs = [loadMarket(), loadMtfMatrix()];
      if (state.activeView === 'backtest') jobs.push(runBacktest());
      if (state.activeView === 'terminal') jobs.push(refreshTerminalOrderFlow());
      await Promise.all(jobs);
      startLiveStream();
      if (state.activeView === 'tvpro') renderTradingViewProWidget();
      if (state.activeView === 'brain') window.AetherBrain?.refresh();
      window.AetherChat?.refreshContext();
    });
  });

  const idxSel = document.getElementById('indian-index-quick-select');
  if (idxSel) {
    fetch('/api/orderflow/symbols').then(r => r.ok ? r.json() : null).then(d => {
      if (!Array.isArray(d?.india)) return;
      idxSel.innerHTML = '<option value="">🇮🇳 All Indices...</option>' +
        d.india.map(i => `<option value="${i.symbol}">${i.symbol} — ${i.displayName}</option>`).join('');
    }).catch(() => {});
    idxSel.addEventListener('change', async () => {
      if (!idxSel.value) return;
      await selectScannedAsset(idxSel.value);
    });
  }

  document.getElementById('btn-open-full-orderflow')?.addEventListener('click', () => {
    switchView('orderflow');
    if (window.OrderFlowTerminal) {
      window.OrderFlowTerminal.init(state.symbol);
    }
  });

  document.querySelectorAll('#timeframe-pills .seg-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      document.querySelectorAll('#timeframe-pills .seg-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.timeframe = btn.dataset.tf;
      saveUiSession();
      const tfJobs = [loadMarket(), scanSetups()];
      if (state.activeView === 'backtest') tfJobs.push(runBacktest());
      await Promise.all(tfJobs);
      startLiveStream();
      if (state.activeView === 'tvpro') renderTradingViewProWidget();
      if (state.activeView === 'brain') window.AetherBrain?.refresh();
      window.AetherChat?.refreshContext();
    });
  });

  document.getElementById('strategy-select').addEventListener('change', async e => {
    state.strategy = e.target.value;
    saveUiSession();
    const stratJobs = [loadMarket()];
    if (state.activeView === 'backtest') stratJobs.push(runBacktest());
    await Promise.all(stratJobs);
    startLiveStream();
    showToast(`Switched model to ${e.target.options[e.target.selectedIndex].text}`);
  });

  document.getElementById('btn-toggle-stream').addEventListener('click', () => {
    state.streamEnabled = !state.streamEnabled;
    saveUiSession();
    if (state.streamEnabled) {
      startLiveStream();
      showToast('Live 2s stream resumed');
    } else {
      stopLiveStream();
      showToast('Live stream paused');
    }
  });

  document.getElementById('btn-fullscreen-chart')?.addEventListener('click', () => {
    void toggleCardFullscreen('main-chart-card', 'btn-fullscreen-chart');
  });

  document.getElementById('btn-fullscreen-tvpro')?.addEventListener('click', () => {
    void toggleCardFullscreen('tvpro-card', 'btn-fullscreen-tvpro');
  });

  document.getElementById('btn-fullscreen-orderflow')?.addEventListener('click', () => {
    void toggleCardFullscreen('orderflow-card', 'btn-fullscreen-orderflow');
  });

  document.getElementById('mtf-symbol-select')?.addEventListener('change', () => {
    void loadAutonomousMtfAgents(false);
  });

  document.getElementById('btn-mtf-refresh')?.addEventListener('click', () => {
    void loadAutonomousMtfAgents(false);
  });

  document.getElementById('btn-mtf-reeval')?.addEventListener('click', () => {
    void loadAutonomousMtfAgents(true);
  });

  document.addEventListener('fullscreenchange', () => {
    const mainCard = document.getElementById('main-chart-card');
    const mainBtn = document.getElementById('btn-fullscreen-chart');
    if (mainCard && document.fullscreenElement !== mainCard && !mainCard.classList.contains('is-fullscreen')) {
      if (mainBtn) mainBtn.textContent = '⛶ Fullscreen';
    } else if (mainCard && document.fullscreenElement !== mainCard && mainCard.classList.contains('is-fullscreen')) {
      mainCard.classList.remove('is-fullscreen');
      if (mainBtn) mainBtn.textContent = '⛶ Fullscreen';
    }

    const tvCard = document.getElementById('tvpro-card');
    const tvBtn = document.getElementById('btn-fullscreen-tvpro');
    if (tvCard && document.fullscreenElement !== tvCard && tvCard.classList.contains('is-fullscreen')) {
      tvCard.classList.remove('is-fullscreen');
      if (tvBtn) tvBtn.textContent = '⛶ Fullscreen';
    }
    setTimeout(resizeCharts, 60);
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      const mainCard = document.getElementById('main-chart-card');
      const tvCard = document.getElementById('tvpro-card');
      if (mainCard?.classList.contains('is-fullscreen')) {
        void toggleCardFullscreen('main-chart-card', 'btn-fullscreen-chart');
      }
      if (tvCard?.classList.contains('is-fullscreen')) {
        void toggleCardFullscreen('tvpro-card', 'btn-fullscreen-tvpro');
      }
    } else if ((e.key === 'f' || e.key === 'F') && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
      if (state.activeView === 'terminal') {
        void toggleCardFullscreen('main-chart-card', 'btn-fullscreen-chart');
      } else if (state.activeView === 'tvpro') {
        void toggleCardFullscreen('tvpro-card', 'btn-fullscreen-tvpro');
      }
    }
  });

  document.getElementById('toggle-emas').addEventListener('change', () => { applyLayerVisibility(); saveUiSession(); });
  document.getElementById('toggle-vwap').addEventListener('change', () => { applyLayerVisibility(); saveUiSession(); });
  document.getElementById('toggle-bb')?.addEventListener('change', () => { applyLayerVisibility(); saveUiSession(); });
  document.getElementById('toggle-supertrend')?.addEventListener('change', () => { applyLayerVisibility(); saveUiSession(); });
  document.getElementById('osc-mode-select')?.addEventListener('change', () => {
    applyLayerVisibility();
    oscillatorChart?.timeScale().fitContent();
    saveUiSession();
  });
  document.getElementById('toggle-liquidity').addEventListener('change', () => { saveUiSession(); void loadMarket(); });

  for (const id of [...STUDIO_FIELD_IDS, ...ORDER_INPUT_IDS]) {
    document.getElementById(id)?.addEventListener('change', saveUiSession);
  }
  document.getElementById('set-trailing')?.addEventListener('change', saveUiSession);

  document.querySelectorAll('.tpsl-chips [data-tp-pct]').forEach(btn => {
    btn.addEventListener('click', () => {
      const pct = btn.dataset.tpPct;
      const pctEl = document.getElementById('order-tp-pct');
      const priceEl = document.getElementById('order-tp-price');
      if (pctEl) pctEl.value = pct;
      if (priceEl) priceEl.value = '';
      saveUiSession();
      showToast(`Target TP set to +${pct}%`);
    });
  });

  document.querySelectorAll('.tpsl-chips [data-rr]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const rr = Number(btn.dataset.rr);
      const rrInput = document.getElementById('set-rr');
      if (rrInput) rrInput.value = rr;
      await fetchJson('/api/worker/configure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: getSettingsFromUI() })
      });
      showToast(`Risk:Reward updated to 1:${rr}`);
    });
  });

  document.getElementById('btn-update-tpsl')?.addEventListener('click', async () => {
    const tpPrice = Number(document.getElementById('order-tp-price')?.value || 0);
    const tpPct = Number(document.getElementById('order-tp-pct')?.value || 0);
    const slPrice = Number(document.getElementById('order-sl-price')?.value || 0);
    const slPct = Number(document.getElementById('order-sl-pct')?.value || 0);
    try {
      const w = await fetchJson('/api/worker/position/tpsl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          takeProfit: tpPrice > 0 ? tpPrice : undefined,
          tpPercent: tpPct > 0 ? tpPct : undefined,
          stopLoss: slPrice > 0 ? slPrice : undefined,
          slPercent: slPct > 0 ? slPct : undefined,
          riskRewardRatio: Number(document.getElementById('set-rr')?.value || 2.5)
        })
      });
      renderWorkerState(w);
      showToast('Updated open position TP/SL targets');
    } catch (err) {
      showToast(`TP/SL update failed: ${err.message}`);
    }
  });

  document.getElementById('btn-tv-analyze').addEventListener('click', async () => {
    const urlOrSymbol = document.getElementById('tv-url-input').value.trim();
    if (!urlOrSymbol) return;
    try {
      const res = await fetchJson('/api/tv/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urlOrSymbol, timeframe: state.timeframe, action: 'ANALYZE' })
      });
      state.symbol = res.parsed.symbol;
      if (res.timeframe) state.timeframe = res.timeframe;
      syncAllUISelectors();
      if (!['terminal', 'tvpro'].includes(state.activeView)) {
        switchView('terminal');
      }
      saveUiSession();
      renderWorkerState(res.workerState);
      await Promise.all([loadMarket(), loadMtfMatrix(), runBacktest()]);
      startLiveStream();
      showToast(`Analyzed ${state.symbol} (${state.timeframe})`);
    } catch (err) {
      showToast(`Analyze failed: ${err.message}`);
    }
  });

  document.getElementById('tv-url-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') document.getElementById('btn-tv-analyze').click();
  });

  document.getElementById('btn-take-setup')?.addEventListener('click', async () => {
    try {
      const tpPrice = Number(document.getElementById('order-tp-price')?.value || 0);
      const tpPct = Number(document.getElementById('order-tp-pct')?.value || 0);
      const slPrice = Number(document.getElementById('order-sl-price')?.value || 0);
      const slPct = Number(document.getElementById('order-sl-pct')?.value || 0);
      const res = await fetchJson('/api/webhook/tradingview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: state.symbol,
          action: 'BUY',
          timeframe: state.timeframe,
          takeProfit: tpPrice > 0 ? tpPrice : undefined,
          tpPercent: tpPct > 0 ? tpPct : undefined,
          stopLoss: slPrice > 0 ? slPrice : undefined,
          slPercent: slPct > 0 ? slPct : undefined,
          riskRewardRatio: Number(document.getElementById('set-rr')?.value || 2.5)
        })
      });
      renderWorkerState(res.workerState);
      showToast(`Opened Paper LONG on ${state.symbol}`);
    } catch (err) {
      showToast(`Order error: ${err.message}`);
    }
  });

  document.getElementById('btn-close-setup')?.addEventListener('click', async () => {
    try {
      const res = await fetchJson('/api/webhook/tradingview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: state.symbol, action: 'SELL', timeframe: state.timeframe })
      });
      renderWorkerState(res.workerState);
      showToast(`Closed Paper Position on ${state.symbol}`);
    } catch (err) {
      showToast(`Close error: ${err.message}`);
    }
  });

  document.getElementById('btn-worker-start')?.addEventListener('click', async () => {
    try {
      const w = await fetchJson('/api/worker/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: state.symbol,
          timeframe: state.timeframe,
          strategyId: state.strategy,
          pollIntervalMs: 8000,
          settings: getSettingsFromUI()
        })
      });
      renderWorkerState(w);
      showToast(`Auto-Bot started on ${state.symbol}`);
    } catch (err) {
      showToast(`Start failed: ${err.message}`);
    }
  });

  document.getElementById('btn-active-intraday')?.addEventListener('click', async () => {
    try {
      if (typeof applyPreset === 'function') applyPreset('intraday');
      state.timeframe = '5m';
      state.strategy = 'multi_agent_council';
      const baseSettings = typeof getSettingsFromUI === 'function' ? getSettingsFromUI() : {};
      const intradaySettings = {
        ...baseSettings,
        maxDailyTrades: Math.max(Number(baseSettings.maxDailyTrades) || 0, 1000),
        dailyProfitTargetPercent: 8.0,
        maxOpenPositions: 6,
        lossCooldownMinutes: 10,
        minSetupConfidence: 55,
        maxPortfolioHeatPercent: 4.5,
        partialTpR: 1.2,
        breakEvenR: 0.85
      };
      applySettingsObjectToUI(intradaySettings);
      syncAllUISelectors();
      saveUiSession();
      const w = await fetchJson('/api/worker/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: state.symbol,
          timeframe: '5m',
          strategyId: 'multi_agent_council',
          autoRotateMarkets: true,
          maxConcurrentPositions: 6,
          pollIntervalMs: 8000,
          settings: intradaySettings
        })
      });
      renderWorkerState(w);
      const stratJobs = [loadMarket()];
    if (state.activeView === 'backtest') stratJobs.push(runBacktest());
    await Promise.all(stratJobs);
      startLiveStream();
      showToast('5m Active Intraday Turbo engaged (6 slots · 8s scan · 50+ trades/day)');
    } catch (err) {
      showToast(`Intraday mode failed: ${err.message}`);
    }
  });

  document.getElementById('btn-worker-stop')?.addEventListener('click', async () => {
    try {
      const w = await fetchJson('/api/worker/stop', { method: 'POST' });
      renderWorkerState(w);
      showToast('Auto-Bot paused');
    } catch (err) {
      showToast(`Stop failed: ${err.message}`);
    }
  });

  document.getElementById('btn-worker-tick')?.addEventListener('click', async () => {
    try {
      const w = await fetchJson('/api/worker/tick', { method: 'POST' });
      renderWorkerState(w);
      showToast('Executed live market tick');
    } catch (err) {
      showToast(`Tick failed: ${err.message}`);
    }
  });

  document.getElementById('btn-worker-reset')?.addEventListener('click', async () => {
    try {
      const s = getSettingsFromUI();
      const w = await fetchJson('/api/worker/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initialBalance: s.initialBalance })
      });
      renderWorkerState(w);
      showToast(`Paper wallet reset to $${s.initialBalance}`);
    } catch (err) {
      showToast(`Reset failed: ${err.message}`);
    }
  });

  document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      applyPreset(btn.dataset.preset);
      showToast(`Applied ${btn.dataset.preset} preset`);
    });
  });

  document.getElementById('btn-apply-settings').addEventListener('click', async () => {
    const settings = getSettingsFromUI();
    await fetchJson('/api/worker/configure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: state.symbol, timeframe: state.timeframe, strategyId: state.strategy, settings })
    });
    await Promise.all([loadMarket(), runBacktest(), scanSetups()]);
    startLiveStream();
    showToast('Settings applied & live stream updated');
  });

  document.getElementById('btn-reset-settings').addEventListener('click', async () => {
    applyPreset('balanced');
    const stratJobs = [loadMarket()];
    if (state.activeView === 'backtest') stratJobs.push(runBacktest());
    await Promise.all(stratJobs);
    showToast('Settings restored to defaults');
  });

  document.getElementById('btn-scan-setups').addEventListener('click', scanSetups);
  document.querySelectorAll('#scanner-market-pills .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#scanner-market-pills .seg-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.scannerMarket = btn.dataset.mkt || 'all';
      saveUiSession();
      void scanSetups();
    });
  });
  document.getElementById('btn-run-backtest')?.addEventListener('click', runBacktest);
  document.getElementById('btn-run-perf')?.addEventListener('click', runPerformanceAnalytics);
  document.getElementById('btn-run-loss-audit')?.addEventListener('click', runLossAudit);
  document.getElementById('btn-run-walkforward')?.addEventListener('click', runWalkForwardCV);
  document.getElementById('btn-run-optimize')?.addEventListener('click', runWalkForwardOptimize);
  document.getElementById('btn-refresh-analyst')?.addEventListener('click', () => void loadAnalystBriefing());
  document.getElementById('btn-worker-pause')?.addEventListener('click', async () => {
    const label = document.getElementById('btn-worker-pause')?.textContent || '';
    const endpoint = label.includes('Resume') ? '/api/worker/resume' : '/api/worker/pause';
    const w = await fetchJson(endpoint, { method: 'POST' });
    renderWorkerState(w);
    showToast(w.paused ? 'Trading paused' : 'Trading resumed');
  });
  document.getElementById('btn-worker-emergency')?.addEventListener('click', async () => {
    const w = await fetchJson('/api/worker/emergency-stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Dashboard Emergency Kill Switch' })
    });
    renderWorkerState(w);
    showToast('🛑 Emergency trading shutdown activated');
  });
  document.getElementById('btn-worker-reset-breaker')?.addEventListener('click', async () => {
    const w = await fetchJson('/api/worker/reset-breaker', { method: 'POST' });
    renderWorkerState(w);
    showToast('Circuit breaker unlocked');
  });
  document.getElementById('worker-auto-rotate')?.addEventListener('change', async e => {
    const w = await fetchJson('/api/worker/configure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoRotateMarkets: e.target.checked })
    });
    renderWorkerState(w);
    showToast(e.target.checked ? 'Autonomous multi-market rotation ON' : 'Locked to single asset');
  });
  document.getElementById('worker-news-enabled')?.addEventListener('change', async e => {
    const w = await fetchJson('/api/worker/configure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newsTradingEnabled: e.target.checked })
    });
    renderWorkerState(w);
    showToast(e.target.checked ? 'World Economic News AI Trading ON' : 'News AI Trading OFF');
  });
  document.getElementById('btn-run-arena')?.addEventListener('click', () => void runStrategyArena());
  document.getElementById('btn-apply-arena-winner')?.addEventListener('click', () => {
    if (lastArenaWinnerId) void activateStrategyFromArena(lastArenaWinnerId);
    else showToast('Run the Strategy Arena first');
  });
  document.getElementById('arena-auto-select')?.addEventListener('change', async e => {
    const w = await fetchJson('/api/worker/configure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoSelectStrategy: e.target.checked })
    });
    renderWorkerState(w);
    showToast(e.target.checked ? 'Arena Auto-Selector ON' : 'Manual Strategy Mode');
  });
  document.getElementById('btn-refresh-news')?.addEventListener('click', () => loadMacroNews(true));
  document.getElementById('btn-run-predictions')?.addEventListener('click', () => loadAgentPredictions(true));
  document.getElementById('btn-notify-premarket')?.addEventListener('click', async () => {
    try {
      const rec = await fetchJson('/api/predictions/premarket/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true })
      });
      await loadPreMarketStatus();
      showToast(rec.telegramSent ? `Pre-market alert sent (${rec.predictionCount} assets)` : `Prediction ready (${rec.telegramReason})`);
    } catch (err) {
      showToast(`Pre-market notify failed: ${err.message}`);
    }
  });
  document.getElementById('btn-news-analyze')?.addEventListener('click', async () => {
    const headline = document.getElementById('news-custom-headline')?.value.trim();
    const res = await fetchJson('/api/news/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ headline, autoTrade: false })
    });
    if (res.snapshot) renderMacroSnapshot(res.snapshot);
    if (res.state) renderWorkerState(res.state);
    showToast(headline ? `Analyzed headline (${res.headlineItem?.catalyst || 'Macro'})` : 'Refreshed live macro news');
  });
  document.getElementById('btn-news-trade')?.addEventListener('click', async () => {
    const headline = document.getElementById('news-custom-headline')?.value.trim();
    if (!headline) return showToast('Enter a breaking news headline first');
    const res = await fetchJson('/api/news/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ headline, autoTrade: true })
    });
    if (res.snapshot) renderMacroSnapshot(res.snapshot);
    if (res.state) renderWorkerState(res.state);
    showToast(`Evaluated macro catalyst & triggered smart scan`);
  });
  document.getElementById('btn-dex-scan')?.addEventListener('click', () => scanDexToken());
  document.getElementById('dex-mint-input')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') void scanDexToken();
  });
  document.getElementById('btn-dex-radar')?.addEventListener('click', loadDexRadar);
  document.getElementById('btn-dex-telegram')?.addEventListener('click', async () => {
    const mint = document.getElementById('dex-mint-input')?.value.trim();
    if (!mint) return showToast('Enter a Solana mint address first');
    const res = await fetchJson('/api/alerts/telegram/send-dex', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mint })
    });
    showToast(res.sent ? '📲 DEX Risk Report sent to Telegram' : `Telegram not sent: ${res.reason}`);
  });
  document.getElementById('btn-refresh').addEventListener('click', async () => {
    await Promise.all([loadMarket(), loadMtfMatrix(), refreshWorkerStatus(), scanSetups()]);
    showToast('Dashboard data refreshed');
  });

  document.getElementById('btn-copy-webhook').addEventListener('click', () => {
    navigator.clipboard?.writeText(document.getElementById('webhook-url').textContent);
    showToast('Webhook URL copied');
  });

  document.getElementById('btn-copy-json').addEventListener('click', () => {
    navigator.clipboard?.writeText(document.getElementById('webhook-json-preview').textContent);
    showToast('Alert JSON copied');
  });

  document.getElementById('btn-sim-buy').addEventListener('click', () => quickPaperBuy(state.symbol));
  document.getElementById('btn-sim-sell').addEventListener('click', async () => {
    const res = await fetchJson('/api/webhook/tradingview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: state.symbol, action: 'SELL', timeframe: state.timeframe })
    });
    renderWorkerState(res.workerState);
    showToast(`Test SELL alert executed on ${state.symbol}`);
  });

  document.getElementById('btn-send-telegram-setup').addEventListener('click', async () => {
    const res = await fetchJson('/api/alerts/telegram/send-setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: state.symbol,
        timeframe: state.timeframe,
        strategyId: state.strategy,
        settings: getSettingsFromUI()
      })
    });
    if (res.sent) {
      showToast(`📩 Entry/SL/TP sent to Telegram for ${state.symbol}`);
    } else {
      showToast(`Telegram not sent: ${res.reason} (Configure in Studio)`);
    }
  });

  document.getElementById('btn-save-telegram').addEventListener('click', async () => {
    try {
      const cfg = await fetchJson('/api/alerts/telegram/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          botToken: document.getElementById('tg-bot-token').value.trim(),
          chatId: document.getElementById('tg-chat-id').value.trim(),
          minScore: Number(document.getElementById('tg-min-score').value || 75),
          cooldownMinutes: Number(document.getElementById('tg-cooldown').value || 15),
          enabled: document.getElementById('tg-enabled').checked
        })
      });
      renderTelegramConfig(cfg);
      showToast('Telegram alert settings saved');
    } catch (err) {
      showToast(`Save failed: ${err.message}`);
    }
  });

  document.getElementById('btn-detect-telegram')?.addEventListener('click', async () => {
    try {
      const res = await fetchJson('/api/alerts/telegram/detect', { method: 'POST' });
      if (res.config) renderTelegramConfig(res.config);
      showToast(`✅ Linked Chat ID ${res.chatId}! Check Telegram for welcome message.`);
    } catch (err) {
      await loadTelegramConfig();
      showToast(`Auto-detect: ${err.message}`);
    }
  });

  document.getElementById('btn-test-telegram').addEventListener('click', async () => {
    try {
      await fetchJson('/api/alerts/telegram/test', { method: 'POST' });
      await loadTelegramConfig();
      showToast('✅ Test message delivered to Telegram!');
    } catch (err) {
      await loadTelegramConfig();
      showToast(`Telegram test failed: ${err.message}`);
    }
  });
}

function renderTelegramConfig(cfg) {
  const badge = document.getElementById('tg-status-badge');
  if (badge) {
    badge.textContent = cfg.configured && cfg.enabled
      ? 'ACTIVE'
      : cfg.needsPairing
        ? 'NEEDS /START'
        : cfg.configured
          ? 'PAUSED'
          : 'NOT SET';
    badge.className = `status-badge ${cfg.configured && cfg.enabled ? 'running' : ''}`;
  }
  const helperEl = document.getElementById('tg-helper-msg');
  if (helperEl) {
    if (cfg.lastError) {
      helperEl.textContent = `⚠️ ${cfg.lastError}`;
      helperEl.style.color = '#f59e0b';
    } else if (cfg.needsPairing) {
      helperEl.textContent = '📲 Open your bot in Telegram, press Start (/start), then click Auto-Detect Chat ID.';
      helperEl.style.color = '#38bdf8';
    } else if (cfg.configured) {
      helperEl.textContent = `✅ Paired with Chat ID ${cfg.chatId}.`;
      helperEl.style.color = '#22c55e';
    } else {
      helperEl.textContent = 'Enter your @BotFather token, message your bot /start in Telegram, and click Auto-Detect Chat ID.';
      helperEl.style.color = '';
    }
  }
  const tokenEl = document.getElementById('tg-bot-token');
  const chatEl = document.getElementById('tg-chat-id');
  const scoreEl = document.getElementById('tg-min-score');
  const coolEl = document.getElementById('tg-cooldown');
  const enEl = document.getElementById('tg-enabled');

  if (tokenEl && cfg.maskedToken) tokenEl.value = cfg.maskedToken;
  if (chatEl) chatEl.value = cfg.chatId || '';
  if (scoreEl) scoreEl.value = cfg.minScore;
  if (coolEl) coolEl.value = cfg.cooldownMinutes;
  if (enEl) enEl.checked = cfg.enabled;
}

async function loadTelegramConfig() {
  try {
    const cfg = await fetchJson('/api/alerts/telegram/config');
    renderTelegramConfig(cfg);
  } catch {
    // Ignore
  }
}

window.addEventListener('DOMContentLoaded', async () => {
  const webhookEl = document.getElementById('webhook-url');
  if (webhookEl) webhookEl.textContent = `${window.location.origin}/api/webhook/tradingview`;

  window.addEventListener('beforeunload', saveUiSession);

  // Hydrate persisted server worker settings first, then restore exact browser UI session
  let initialWorkerState = null;
  try {
    initialWorkerState = await fetchJson('/api/worker/status');
    if (initialWorkerState) {
      if (initialWorkerState.symbol) state.symbol = initialWorkerState.symbol;
      if (initialWorkerState.timeframe) state.timeframe = initialWorkerState.timeframe;
      if (initialWorkerState.strategyId) state.strategy = initialWorkerState.strategyId;
      applySettingsObjectToUI(initialWorkerState.settings);
    }
  } catch {
    // Non-fatal
  }

  restoreUiSession();

  const params = new URLSearchParams(window.location.search);
  const urlSymbol = params.get('symbol');
  const urlView = params.get('view');
  if (urlSymbol) {
    state.symbol = urlSymbol;
    if (!urlView) state.activeView = 'terminal';
  }
  if (urlView) state.activeView = urlView;
  syncAllUISelectors();

  initCharts();
  bindEvents();

  // Restore exact active view & chart layers without starting over
  switchView(state.activeView);
  applyLayerVisibility();
  if (initialWorkerState) renderWorkerState(initialWorkerState);

  // Render live price chart & resume live stream if enabled
  await loadMarket();
  if (state.streamEnabled) {
    startLiveStream();
  } else {
    stopLiveStream();
  }
  updateCountdownClock();
  setInterval(updateCountdownClock, 1000);

  if (state.activeView === 'dexshield' && document.getElementById('dex-mint-input')?.value.trim()) {
    void scanDexToken();
  }

  // Load secondary analytics, MTF matrix, and scanner in background
  void loadTelegramConfig();
  void runBacktest();
  void loadMtfMatrix();
  setInterval(() => { if (!document.hidden) void loadMtfMatrix(); }, 10000);
  setTimeout(() => void scanSetups(), 1200);
  setInterval(() => { if (!document.hidden) void refreshWorkerStatus(); }, 5000);
});

function fmtUsdCompact(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '--';
  const n = Number(v);
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

function selectOrderflowSymbol(sym) {
  if (window.OrderFlowTerminal) {
    window.OrderFlowTerminal.selectSymbol(sym);
  }
}
window.selectOrderflowSymbol = selectOrderflowSymbol;

async function ensureOrderflowScreenerLoaded() {
  const ext = document.getElementById('btn-orderflow-external');
  if (ext) {
    fetch('/api/orderflow/status').then(r => r.ok ? r.json() : null).then(d => {
      if (d?.url) ext.href = d.url;
    }).catch(() => {});
  }
  if (window.OrderFlowTerminal) {
    window.OrderFlowTerminal.init(state.symbol);
  }
}

async function loadNativeOrderflowScreener() {
  if (window.OrderFlowTerminal) {
    await window.OrderFlowTerminal.refresh();
  }
}

async function refreshTerminalOrderFlow() {
  const symEl = document.getElementById('of-symbol-label');
  const biasEl = document.getElementById('of-bias-pill');
  const sumEl = document.getElementById('of-summary-meta');
  const domEl = document.getElementById('of-dom-ladder');
  const fpEl = document.getElementById('of-footprint-list');
  const btEl = document.getElementById('of-big-trades');
  const stripEl = document.getElementById('of-screener-strip');
  if (!domEl) return;

  const activeSym = state.symbol || 'BTC/USDT';
  const cs = curSign(activeSym);
  if (symEl) symEl.textContent = activeSym;

  try {
    const [snapRes, scrRes] = await Promise.all([
      fetch(`/api/orderflow/snapshot?symbol=${encodeURIComponent(activeSym)}`).then(r => r.ok ? r.json() : null),
      fetch('/api/orderflow/screener?market=all').then(r => r.ok ? r.json() : null)
    ]);

    const s = snapRes?.snapshot;
    if (s) {
      if (biasEl) {
        biasEl.textContent = `${s.flowBias} (${s.flowConfidence}%)`;
        biasEl.className = `regime-tag ${s.flowBias === 'BULLISH' ? 'bull' : s.flowBias === 'BEARISH' ? 'bear' : 'chop'}`;
      }
      if (sumEl) {
        const oiText = s.openInterestUsd ? ` · OI ${cs}${(s.openInterestUsd / 1e6).toFixed(1)}M` : '';
        const divText = s.cvdDivergence && s.cvdDivergence !== 'ALIGNED' ? ` · ${s.cvdDivergence}` : '';
        const microText = s.microstructureSignal ? ` · ${s.microstructureSignal}` : '';
        sumEl.textContent = `${s.summary}${oiText}${divText}${microText}`;
      }

      const fmtUsdShort = (v) => {
        if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
        const n = Number(v);
        const sign = n < 0 ? '-' : n > 0 ? '+' : '';
        const abs = Math.abs(n);
        if (abs >= 1e6) return `${sign}${cs}${(abs / 1e6).toFixed(2)}M`;
        if (abs >= 1e3) return `${sign}${cs}${(abs / 1e3).toFixed(1)}K`;
        return `${sign}${cs}${abs.toFixed(0)}`;
      };
      const microEl = document.getElementById('of-tel-micro');
      if (microEl) {
        const mp = s.microprice ?? s.midPrice;
        microEl.textContent = `${cs}${Number(mp).toLocaleString()} (Spr ${s.spreadBps}bp)`;
        microEl.style.color = mp >= s.midPrice ? '#6ee7b7' : '#fda4af';
      }
      const skewEl = document.getElementById('of-tel-skew');
      if (skewEl) {
        const sk = typeof s.depthSkew10bp === 'number' ? s.depthSkew10bp * 100 : s.bookImbalance * 100;
        skewEl.textContent = `${sk >= 0 ? '+' : ''}${sk.toFixed(1)}%`;
        skewEl.style.color = sk >= 8 ? '#6ee7b7' : sk <= -8 ? '#fda4af' : '#e2e8f0';
      }
      const takerEl = document.getElementById('of-tel-taker');
      if (takerEl) {
        takerEl.textContent = s.takerBuySellRatio != null
          ? `${s.takerBuySellRatio.toFixed(2)}x${s.longShortRatio != null ? ` · L/S ${s.longShortRatio.toFixed(2)}` : ''}`
          : `${s.tradeDeltaPct >= 0 ? '+' : ''}${s.tradeDeltaPct}% Δ`;
        takerEl.style.color = (s.takerBuySellRatio ?? 1) >= 1.05 ? '#6ee7b7' : (s.takerBuySellRatio ?? 1) <= 0.95 ? '#fda4af' : '#e2e8f0';
      }
      const spEl = document.getElementById('of-tel-spotperp');
      if (spEl) {
        spEl.textContent = `S ${fmtUsdShort(s.spotCvdUsd)} · P ${fmtUsdShort(s.perpCvdUsd)}`;
        spEl.style.color = s.cvdDivergence === 'BULLISH_DIVERGENCE' ? '#6ee7b7' : s.cvdDivergence === 'BEARISH_DIVERGENCE' ? '#fda4af' : '#7dd3fc';
      }
      const msEl = document.getElementById('of-tel-microsig');
      if (msEl) {
        msEl.textContent = s.microstructureSignal || 'Balanced Tape';
        msEl.style.color = s.absorptionBias === 'BULLISH' ? '#6ee7b7' : s.absorptionBias === 'BEARISH' ? '#fda4af' : '#fcd34d';
      }

      const maxDomUsd = Math.max(1, ...((s.topBids || []).map(x => x.usd)), ...((s.topAsks || []).map(x => x.usd)));
      const asksHtml = (s.topAsks || []).slice(0, 6).reverse().map(a => {
        const w = Math.min(100, Math.round((a.usd / maxDomUsd) * 100));
        return `<div class="ofs-dom-row" style="background:linear-gradient(90deg,transparent ${100 - w}%,rgba(244,86,107,0.22) ${100 - w}%);"><span style="color:#fda4af;">${a.price}</span><span class="muted">${Number(a.qty).toFixed(2)}</span><span>${cs}${a.usd.toLocaleString()}</span></div>`;
      }).join('');
      const bidsHtml = (s.topBids || []).slice(0, 6).map(b => {
        const w = Math.min(100, Math.round((b.usd / maxDomUsd) * 100));
        return `<div class="ofs-dom-row" style="background:linear-gradient(90deg,rgba(62,207,142,0.22) ${w}%,transparent ${w}%);"><span style="color:#6ee7b7;">${b.price}</span><span class="muted">${Number(b.qty).toFixed(2)}</span><span>${cs}${b.usd.toLocaleString()}</span></div>`;
      }).join('');
      domEl.innerHTML = (asksHtml || bidsHtml)
        ? `${asksHtml}<div style="border-top:1px dashed rgba(148,163,184,0.28);margin:3px 0;text-align:center;font-size:10px;color:#94a3b8;">MID ${s.midPrice} · IMB ${(s.bookImbalance * 100).toFixed(1)}%</div>${bidsHtml}`
        : '<span class="muted">Awaiting DOM feed</span>';

      if (fpEl) {
        fpEl.innerHTML = (s.footprintLevels || []).slice(0, 9).map(f => {
          const col = f.deltaUsd >= 0 ? '#6ee7b7' : '#fda4af';
          const sign = f.deltaUsd >= 0 ? '+' : '';
          const imbTag = f.askUsd >= Math.max(500, f.bidUsd * 2.5)
            ? '<span style="color:#3ecf8e;font-size:9px;"> BUY-IMB</span>'
            : f.bidUsd >= Math.max(500, f.askUsd * 2.5)
              ? '<span style="color:#f4566b;font-size:9px;"> SELL-IMB</span>'
              : '';
          return `<div style="display:flex;justify-content:space-between;padding:1.5px 0;border-bottom:1px solid rgba(148,163,184,0.06);"><span>${f.price}${imbTag}</span><span style="color:#94a3b8;">${(f.bidUsd / 1000).toFixed(1)}k × ${(f.askUsd / 1000).toFixed(1)}k</span><span style="color:${col};">${sign}${cs}${f.deltaUsd.toLocaleString()}</span></div>`;
        }).join('') || '<span class="muted">No footprint tape</span>';
      }

      if (btEl) {
        const tradesHtml = (s.recentBigTrades || []).slice(0, 6).map(t => {
          const col = t.side === 'BUY' ? '#3ecf8e' : '#f4566b';
          return `<div style="display:flex;justify-content:space-between;padding:1.5px 0;border-bottom:1px solid rgba(148,163,184,0.06);"><span style="color:${col};font-weight:700;">${t.side}</span><span>${t.price}</span><span>${cs}${t.usd.toLocaleString()}</span></div>`;
        }).join('');
        const liqHtml = (s.liquidationClusters || []).map(l =>
          `<div style="display:flex;justify-content:space-between;color:#94a3b8;padding:1px 0;"><span>${l.leverage} Liq</span><span style="color:#fda4af;">L ${l.longLiqPrice}</span><span style="color:#6ee7b7;">S ${l.shortLiqPrice}</span></div>`
        ).join('');
        btEl.innerHTML = `${tradesHtml}${liqHtml ? `<div style="border-top:1px dashed rgba(148,163,184,0.22);margin:4px 0;"></div>${liqHtml}` : ''}` || '<span class="muted">No tape data</span>';
      }
    } else {
      if (biasEl) {
        biasEl.textContent = 'SYNCING';
        biasEl.className = 'regime-tag chop';
      }
      if (sumEl) sumEl.textContent = 'Order flow snapshot pending...';
      domEl.innerHTML = '<span class="muted">Fetching order flow levels...</span>';
      if (fpEl) fpEl.innerHTML = '<span class="muted">—</span>';
      if (btEl) btEl.innerHTML = '<span class="muted">—</span>';
    }

    if (stripEl && Array.isArray(scrRes?.snapshots)) {
      stripEl.innerHTML = scrRes.snapshots.slice(0, 12).map(item => {
        const cls = item.flowBias === 'BULLISH' ? 'buy' : item.flowBias === 'BEARISH' ? 'sell' : 'hold';
        const dSign = item.tradeDeltaPct >= 0 ? '+' : '';
        const flag = isIndianSym(item.symbol) ? '🇮🇳 ' : '';
        return `<button type="button" class="chip-btn" onclick="selectScannedAsset('${item.symbol}')" style="font-size:11px;padding:4px 8px;"><strong>${flag}${item.symbol}</strong> <span class="signal-tag ${cls}" style="font-size:10px;padding:1px 5px;">${item.flowBias}</span> <span class="mono">${dSign}${item.tradeDeltaPct}%</span></button>`;
      }).join('');
    }
  } catch {
    // Non-fatal
  }
}

setInterval(() => {
  const term = document.getElementById('view-terminal');
  if (term && term.classList.contains('active') && !document.hidden) {
    void refreshTerminalOrderFlow();
  }
  const ofs = document.getElementById('view-orderflow');
  if (ofs && ofs.classList.contains('active') && !document.hidden) {
    void loadNativeOrderflowScreener();
  }
}, 5000);

async function loadAutonomousMtfAgents(forceReeval = false) {
  const sel = document.getElementById('mtf-symbol-select');
  const symbol = sel?.value || state.symbol || 'BTC/USDT';
  if (sel && Array.from(sel.options).some(o => o.value === symbol)) sel.value = symbol;

  const reasonEl = document.getElementById('mtf-consensus-reason');
  const tbody = document.getElementById('mtf-agents-tbody');
  if (reasonEl && forceReeval) reasonEl.textContent = 'Running out-of-sample backtests across 1m, 3m, 5m, 15m, 30m, 1h, 4h, 1d for all 8 agents...';

  try {
    const endpoint = forceReeval
      ? `/api/agents/mtf-autonomous/reevaluate?symbol=${encodeURIComponent(symbol)}`
      : `/api/agents/mtf-autonomous?symbol=${encodeURIComponent(symbol)}`;
    const res = await fetch(endpoint, { method: forceReeval ? 'POST' : 'GET' });
    const data = await res.json();
    const r = data?.report;
    if (!r) return;

    const pill = document.getElementById('mtf-consensus-pill');
    if (pill) {
      const cls = r.consensusAction === 'BUY' ? 'buy' : r.consensusAction === 'SELL' ? 'sell' : 'hold';
      pill.className = `signal-tag ${cls}`;
      pill.textContent = `${r.consensusAction} (${r.consensusConfidence}%)`;
    }
    const riskPill = document.getElementById('mtf-risk-pill');
    if (riskPill) {
      riskPill.textContent = r.riskConfig?.executionMode === 'LIVE' ? 'LIVE APPROVED' : 'PAPER MODE';
      riskPill.className = `regime-tag ${r.riskConfig?.executionMode === 'LIVE' ? 'bear' : 'bull'}`;
    }

    const kpiCon = document.getElementById('mtf-kpi-consensus');
    if (kpiCon) kpiCon.textContent = `${r.consensusAction} @ ${r.entryPrice} (${r.consensusConfidence}%)`;
    const kpiVotes = document.getElementById('mtf-kpi-votes');
    if (kpiVotes) kpiVotes.innerHTML = `<span style="color:#6ee7b7;">${r.buyVotes} BUY</span> · <span style="color:#fda4af;">${r.sellVotes} SELL</span> · <span style="color:#94a3b8;">${r.holdVotes} HOLD</span>`;
    const kpiConf = document.getElementById('mtf-kpi-conflict');
    if (kpiConf) {
      kpiConf.textContent = r.conflictDetected ? '⚠ CONFLICT DETECTED' : '✓ ALIGNED';
      kpiConf.style.color = r.conflictDetected ? '#fbbf24' : '#6ee7b7';
    }
    const kpiMkt = document.getElementById('mtf-kpi-market');
    if (kpiMkt) kpiMkt.textContent = `${r.marketCondition?.regime || 'UNKNOWN'} (ADX ${Number(r.marketCondition?.adx || 0).toFixed(1)})`;
    const kpiRisk = document.getElementById('mtf-kpi-risk');
    if (kpiRisk) {
      const slText = r.stopLoss ? `SL ${r.stopLoss} · R:R ${r.riskRewardRatio}` : 'No Active Entry';
      kpiRisk.textContent = `${r.riskApproved ? '✓ PASS' : '✕ BLOCKED'} · ${slText}`;
      kpiRisk.style.color = r.riskApproved ? '#6ee7b7' : '#fda4af';
    }
    if (reasonEl) {
      reasonEl.textContent = `${r.consensusReason}${r.conflictDetected ? ` | ${r.conflictSummary}` : ''}`;
    }

    if (tbody && Array.isArray(r.agents)) {
      tbody.innerHTML = r.agents.map(a => {
        const cls = a.signal === 'BUY' ? 'buy' : a.signal === 'SELL' ? 'sell' : 'hold';
        const p = a.performance || {};
        const slTp = a.stopLoss && a.takeProfit ? `${a.stopLoss} / ${a.takeProfit} (${a.riskRewardRatio}R)` : '--';
        const top3 = (a.timeframeComparison || []).slice(0, 3).map(t => `${t.timeframe}:${t.signalQualityScore}`).join(' · ');
        return `<tr style="border-bottom:1px solid rgba(148,163,184,0.1);">
          <td style="padding:7px 8px;"><strong>${a.name}</strong><div class="muted" style="font-size:10px;">${a.role}</div></td>
          <td style="padding:7px 8px;"><span class="chip-btn" style="padding:2px 7px;font-weight:700;color:#38bdf8;">${a.selectedTimeframe}</span><div class="muted" style="font-size:10px;margin-top:2px;">${top3}</div></td>
          <td style="padding:7px 8px;color:#cbd5e1;">${a.strategyLabel}</td>
          <td style="padding:7px 8px;"><span class="signal-tag ${cls}">${a.signal}</span></td>
          <td style="padding:7px 8px;">${a.confidence}%</td>
          <td style="padding:7px 8px;">${slTp}</td>
          <td style="padding:7px 8px;">${Number(p.winRate || 0).toFixed(0)}% / ${Number(p.profitFactor || 0).toFixed(2)} / ${Number(p.maxDrawdownPercent || 0).toFixed(1)}%</td>
          <td style="padding:7px 8px;">${p.totalTrades || 0} / $${Number(p.expectancy || 0).toFixed(1)}</td>
          <td style="padding:7px 8px;max-width:260px;"><strong style="color:#6ee7b7;">${Number(p.signalQualityScore || 0).toFixed(1)}/100</strong><div class="muted" style="font-size:10px;">${a.reason}</div></td>
        </tr>`;
      }).join('');
    }

    const swBody = document.getElementById('mtf-switch-tbody');
    if (swBody) {
      const hist = r.switchHistory || [];
      swBody.innerHTML = hist.length > 0
        ? hist.map(sw => `<tr style="border-bottom:1px solid rgba(148,163,184,0.1);">
            <td style="padding:6px 8px;">${new Date(sw.timestamp).toLocaleString()}</td>
            <td style="padding:6px 8px;font-weight:700;">${sw.agentName}</td>
            <td style="padding:6px 8px;">${sw.symbol}</td>
            <td style="padding:6px 8px;"><span style="color:#fda4af;">${sw.previousTimeframe}</span> → <span style="color:#6ee7b7;font-weight:700;">${sw.newTimeframe}</span></td>
            <td style="padding:6px 8px;color:#cbd5e1;">${sw.reason}</td>
          </tr>`).join('')
        : '<tr><td colspan="5" class="muted" style="padding:8px;">No timeframe switches recorded yet (agents are currently on their optimal validated timeframes).</td></tr>';
    }
  } catch (err) {
    if (reasonEl) reasonEl.textContent = `Error loading MTF agents: ${err.message}`;
  }
}
setTimeout(() => { void refreshTerminalOrderFlow(); }, 1500);
