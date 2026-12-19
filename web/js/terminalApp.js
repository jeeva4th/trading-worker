import { ProChartEngine } from '/js/chartEngine.js';
import { BrainVortex } from '/js/brainVortex.js?v=2';

const state = {
  workspace: 'trade',
  symbol: 'BTC/USDT',
  timeframe: '1h',
  strategyId: 'sniper_orderflow_smc',
  chartMode: 'lw',
  dockTab: 'positions',
  instruments: [],
  activeInstrument: null,
  workerStatus: null,
  lastCandles: [],
  chartEngine: null,
  brainViz: null,
  brainActive: false,
  equityChart: null,
  equitySeries: null,
  sse: null,
  marketLoadSeq: 0
};

async function api(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function fmtPrice(val, sym = state.symbol) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  const inst = state.instruments.find(i => i.displaySymbol === sym) || state.activeInstrument;
  const prec = inst?.pricePrecision ?? 2;
  return n.toFixed(prec);
}

function fmtTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
}

function setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

function escHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function showToast(msg, tone = 'info', durationMs = 3800) {
  const host = document.getElementById('toast-container');
  if (!host) return;
  const el = document.createElement('div');
  el.className = `toast-item ${tone}`;
  el.textContent = String(msg || '');
  host.appendChild(el);
  setTimeout(() => { el.remove(); }, durationMs);
}

// =========================================================================
// WORKSPACE & SUBTAB NAVIGATION (Pauses hidden chart loops)
// =========================================================================
function switchWorkspace(wsId) {
  state.workspace = wsId;
  document.querySelectorAll('.rail-tab').forEach(b => b.classList.toggle('active', b.dataset.ws === wsId));
  document.querySelectorAll('.workspace').forEach(w => w.classList.toggle('active', w.id === `ws-${wsId}`));

  state.chartEngine?.setPaused(wsId !== 'trade' || state.chartMode !== 'lw');
  const brainSubActive = wsId === 'intel' && document.getElementById('sub-brain')?.classList.contains('active');
  state.brainActive = Boolean(brainSubActive);
  if (state.brainActive) {
    const mountEl = document.getElementById('brain-vortex-mount');
    if (!BrainVortex.mounted && mountEl) {
      void BrainVortex.mount(mountEl, { symbol: state.symbol, timeframe: state.timeframe });
    } else {
      BrainVortex.resume();
      void BrainVortex.fetchInitialState(state.symbol, state.timeframe);
    }
  } else {
    BrainVortex.pause();
  }

  if (wsId === 'markets') void runScanner();
  if (wsId === 'intel') void loadMacroNews();
  if (wsId === 'quant') void runLossAutopsy();
  if (wsId === 'system') void loadSystemHealth();
}

window.state = state;
window.selectScannedAsset = sym => {
  selectSymbol(sym);
  switchWorkspace('trade');
};
window.switchAppView = viewId => {
  const map = {
    terminal: () => switchWorkspace('trade'),
    india: () => { switchWorkspace('markets'); document.querySelector('#markets-subtabs [data-sub="india"]')?.click(); },
    dexshield: () => { switchWorkspace('markets'); document.querySelector('#markets-subtabs [data-sub="dex"]')?.click(); },
    scanner: () => { switchWorkspace('markets'); document.querySelector('#markets-subtabs [data-sub="scanner"]')?.click(); },
    brain: () => { switchWorkspace('intel'); document.querySelector('#intel-subtabs [data-sub="brain"]')?.click(); },
    intelcenter: () => { switchWorkspace('intel'); document.querySelector('#intel-subtabs [data-sub="intelcenter"]')?.click(); },
    news: () => { switchWorkspace('intel'); document.querySelector('#intel-subtabs [data-sub="macro"]')?.click(); },
    chat: () => { switchWorkspace('intel'); document.querySelector('#intel-subtabs [data-sub="chat"]')?.click(); },
    analytics: () => switchWorkspace('quant'),
    shell: () => { switchWorkspace('system'); document.querySelector('#system-subtabs [data-sub="shell"]')?.click(); },
    orderflow: () => { switchWorkspace('trade'); document.getElementById('btn-chart-of')?.click(); }
  };
  if (map[viewId]) map[viewId]();
};

function bindSubtabs(groupId) {
  const group = document.getElementById(groupId);
  if (!group) return;
  group.addEventListener('click', e => {
    const btn = e.target.closest('button[data-sub]');
    if (!btn) return;
    const target = btn.dataset.sub;
    const ws = group.closest('.workspace');
    group.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
    ws.querySelectorAll('.subview').forEach(s => s.classList.toggle('active', s.id === `sub-${target}`));

    if (target === 'india') window.IndiaIntel?.init();
    if (target === 'council') void loadCouncil();
    if (target === 'brain') {
      state.brainActive = true;
      const mountEl = document.getElementById('brain-vortex-mount');
      if (!BrainVortex.mounted && mountEl) {
        void BrainVortex.mount(mountEl, { symbol: state.symbol, timeframe: state.timeframe });
      } else {
        BrainVortex.resume();
        void BrainVortex.fetchInitialState(state.symbol, state.timeframe);
      }
    } else if (groupId === 'intel-subtabs') {
      state.brainActive = false;
      BrainVortex.pause();
    }
    if (target === 'intelcenter') window.MarketIntelCenter?.init();
    if (target === 'shell') window.AetherShell?.start();
  });
}

// =========================================================================
// INSTRUMENT REGISTRY, MARKET LOAD & SSE STREAM
// =========================================================================
async function loadInstrumentsAndStrategies() {
  const [instRes, stratRes] = await Promise.all([
    api('/api/instruments').catch(() => ({ instruments: [] })),
    api('/api/strategies').catch(() => ({ strategies: [] }))
  ]);

  state.instruments = instRes.instruments || [];
  renderWatchlist();

  const sel = document.getElementById('sel-strategy');
  if (sel && Array.isArray(stratRes.strategies)) {
    sel.innerHTML = stratRes.strategies
      .map(s => `<option value="${s.id}" ${s.id === state.strategyId ? 'selected' : ''}>${s.name}</option>`)
      .join('');
    sel.addEventListener('change', () => {
      state.strategyId = sel.value;
      void loadMarket();
    });
  }
}

function renderWatchlist() {
  const host = document.getElementById('watchlist-rows');
  if (!host) return;
  host.innerHTML = state.instruments
    .map(i => `
      <div class="watchlist-item ${i.displaySymbol === state.symbol ? 'active' : ''}" data-sym="${escHtml(i.displaySymbol)}">
        <div>
          <span class="mono" style="font-weight:600;">${escHtml(i.displaySymbol)}</span>
          <span class="muted" style="font-size:10px;margin-left:4px;">${escHtml(String(i.marketType || '').replace('binance_', '').toUpperCase())}</span>
        </div>
        <span class="mono sec" data-wl-price="${escHtml(i.displaySymbol)}">—</span>
      </div>
    `).join('');

  host.querySelectorAll('.watchlist-item').forEach(row => {
    row.addEventListener('click', () => selectSymbol(row.dataset.sym));
  });
}

function selectSymbol(sym) {
  state.symbol = sym;
  state.activeInstrument = state.instruments.find(i => i.displaySymbol === sym) || null;
  renderWatchlist();
  setText('top-symbol', sym);
  setText('exec-signal', 'Loading...');
  void loadMarket();
  void checkParity();
  connectStream();
  if (state.chartMode === 'tv') renderTvPro();
  if (state.chartMode === 'of') window.OrderFlowTerminal?.selectSymbol(sym);
  if (state.brainActive) void BrainVortex.fetchInitialState(sym, state.timeframe);
}

async function loadMarket() {
  const seq = ++state.marketLoadSeq;
  const reqSym = state.symbol;
  const t0 = performance.now();
  try {
    const data = await api(`/api/market?symbol=${encodeURIComponent(reqSym)}&timeframe=${encodeURIComponent(state.timeframe)}&strategy=${encodeURIComponent(state.strategyId)}`);
    if (seq !== state.marketLoadSeq || reqSym !== state.symbol) return;
    const latency = Math.round(performance.now() - t0);
    const inst = state.instruments.find(i => i.displaySymbol === state.symbol) || state.activeInstrument;
    state.activeInstrument = inst;

    const candles = data.candles || [];
    state.lastCandles = candles;
    state.chartEngine?.setHistoricalCandles(candles, inst);

    const last = candles[candles.length - 1];
    const prev = candles[candles.length - 2] || last;
    const chgPct = prev && prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;

    setText('top-symbol', state.symbol);
    setText('top-venue', (inst?.marketType || 'BINANCE_SPOT').toUpperCase());
    setText('top-price', last ? fmtPrice(last.close) : '—');
    const chgEl = document.getElementById('top-chg');
    if (chgEl) {
      chgEl.textContent = `${chgPct >= 0 ? '+' : ''}${chgPct.toFixed(2)}%`;
      chgEl.className = `mono ${chgPct >= 0 ? 'bull' : 'bear'}`;
    }

    const basisEl = document.getElementById('top-basis-note');
    if (basisEl) {
      if (inst?.tvBasisNote) {
        basisEl.style.display = 'inline-flex';
        basisEl.textContent = inst.tvBasisNote;
      } else {
        basisEl.style.display = 'none';
      }
    }

    updateFeedLatency(latency, false);

    const diag = data.signal?.diagnostics || {};
    state.chartEngine?.setStructurePriceLines([
      { price: diag.vwap, color: '#848E9C', title: 'VWAP' },
      { price: diag.buySideLiquidity, color: '#F6465D', title: 'BSL' },
      { price: diag.sellSideLiquidity, color: '#0ECB81', title: 'SSL' },
      { price: data.signal?.stopLoss, color: '#F6465D', lineStyle: 0, title: 'SL' },
      { price: data.signal?.takeProfit, color: '#0ECB81', lineStyle: 0, title: 'TP' }
    ]);

    setText('tape-tf', state.timeframe.toUpperCase());
    setText('tape-regime', data.regime?.regime || diag.regime || '—');
    setText('tape-session', data.regime?.session || '—');
    setText('tape-vwap', diag.vwap ? fmtPrice(diag.vwap) : '—');
    setText('tape-liq', `${diag.buySideLiquidity ? fmtPrice(diag.buySideLiquidity) : '—'} / ${diag.sellSideLiquidity ? fmtPrice(diag.sellSideLiquidity) : '—'}`);
    setText('tape-atr', data.regime?.atrPercentile != null ? `${data.regime.atrPercentile}%` : '—');
    setText('tape-tv', inst?.tvSymbol || '—');
    setText('tape-prec', inst ? `${inst.tickSize} / ${inst.pricePrecision}dp` : '—');

    setText('exec-signal', data.signal?.type || 'HOLD');
    setText('exec-score', diag.score != null ? `${diag.score}% (${diag.entryQuality || '—'})` : '—');
    updatePreTradeRiskPreview(data.signal);
  } catch (err) {
    setText('exec-signal', `ERR: ${err.message}`);
  }
}

function updateFeedLatency(ms, stale) {
  setText('top-latency', `${ms} ms`);
  const dot = document.getElementById('top-feed-dot');
  if (!dot) return;
  dot.className = `dot ${stale || ms > 3000 ? 'err' : ms > 800 ? 'warn' : 'ok'}`;
}

async function checkParity() {
  try {
    const r = await api(`/api/data/parity-check?symbol=${encodeURIComponent(state.symbol)}&timeframe=${encodeURIComponent(state.timeframe)}`);
    const badge = document.getElementById('parity-badge');
    if (badge) {
      badge.textContent = r.parityStatus;
      badge.className = `tag ${r.parityStatus === 'OK' ? 'bull' : r.parityStatus === 'GAP_DETECTED' ? 'warn' : 'bear'}`;
    }
    updateFeedLatency(r.feedLatencyMs ?? 0, Boolean(r.stale));
  } catch {}
}

function connectStream() {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
  const url = `/api/stream?symbol=${encodeURIComponent(state.symbol)}&timeframe=${encodeURIComponent(state.timeframe)}`;
  const sse = new EventSource(url);
  const handleTick = ev => {
    try {
      const msg = JSON.parse(ev.data);
      const t0 = msg.timestamp ? Math.max(0, Date.now() - msg.timestamp) : 15;
      updateFeedLatency(t0, false);

      const liveBar = msg.candle || msg.latestCandle;
      if (liveBar && (!msg.symbol || msg.symbol === state.symbol)) {
        state.chartEngine?.queueTickUpdate(liveBar);
        setText('top-price', fmtPrice(liveBar.close));
        const wl = document.querySelector(`[data-wl-price="${state.symbol}"]`);
        if (wl) wl.textContent = fmtPrice(liveBar.close);
      }
      if (msg.workerLive || msg.worker) {
        applyWorkerStatus({ ...(state.workerStatus || {}), ...(msg.workerLive || msg.worker) });
      }
    } catch {}
  };
  sse.onopen = () => updateFeedLatency(0, false);
  sse.onerror = () => {
    const dot = document.getElementById('top-feed-dot');
    if (dot) dot.className = 'dot warn';
  };
  sse.addEventListener('tick', handleTick);
  sse.onmessage = handleTick;
  sse.addEventListener('brain_pulse', ev => {
    try {
      const pulse = JSON.parse(ev.data);
      window.dispatchEvent(new CustomEvent('aether-brain-pulse', { detail: pulse }));
    } catch {}
  });
  state.sse = sse;
}

// =========================================================================
// WORKER STATUS, EXECUTION & BOTTOM DOCK
// =========================================================================
async function refreshWorkerStatus() {
  try {
    const st = await api('/api/worker/status');
    applyWorkerStatus(st);
  } catch {}
}

function applyWorkerStatus(st) {
  state.workerStatus = st;
  setText('exec-equity', `$${Number(st.equity ?? 10000).toFixed(2)}`);
  setText('exec-cash', `$${Number(st.cashBalance ?? st.equity ?? 10000).toFixed(2)}`);
  const upnl = Number(st.unrealizedPnl ?? 0);
  const upnlPct = Number(st.unrealizedPnlPercent ?? 0);
  const upnlEl = document.getElementById('exec-upnl');
  if (upnlEl) {
    upnlEl.textContent = `${upnl >= 0 ? '+' : ''}$${upnl.toFixed(2)} (${upnlPct >= 0 ? '+' : ''}${upnlPct.toFixed(2)}%)`;
    upnlEl.className = `mono ${upnl > 0 ? 'bull' : upnl < 0 ? 'bear' : ''}`;
  }
  const rpnl = Number(st.realizedPnl ?? 0);
  const rpnlEl = document.getElementById('exec-rpnl');
  if (rpnlEl) {
    rpnlEl.textContent = `${rpnl >= 0 ? '+' : ''}$${rpnl.toFixed(2)}`;
    rpnlEl.className = `mono ${rpnl > 0 ? 'bull' : rpnl < 0 ? 'bear' : ''}`;
  }
  const winRate = Number(st.winRate ?? 0);
  const totalTrades = Array.isArray(st.trades) ? st.trades.length : 0;
  setText('exec-winrate', `${winRate.toFixed(1)}% (${totalTrades})`);
  const openPosCount = Array.isArray(st.positions) ? st.positions.length : 0;
  setText('exec-pos-count', `${openPosCount} / ${st.maxConcurrentPositions ?? 3}`);
  const rs = st.riskState || {};
  const dpnl = Number(rs.dailyPnlPercent ?? 0);
  const dpnlEl = document.getElementById('top-daily-pnl');
  if (dpnlEl) {
    dpnlEl.textContent = `${dpnl >= 0 ? '+' : ''}${dpnl.toFixed(2)}%`;
    dpnlEl.className = `mono ${dpnl >= 0 ? 'bull' : 'bear'}`;
  }

  const locked = Boolean(st.circuitBreakerTriggered || rs.dailyLossLimitHit || rs.weeklyLossLimitHit || rs.emergencyShutdown);
  const riskEl = document.getElementById('top-risk-state');
  if (riskEl) {
    riskEl.textContent = locked ? 'LOCKED' : 'ACTIVE';
    riskEl.className = `tag ${locked ? 'bear' : 'bull'}`;
  }
  const resetBreakerBtn = document.getElementById('btn-reset-breaker');
  if (resetBreakerBtn) {
    resetBreakerBtn.style.display = locked ? 'block' : 'none';
  }

  const wEl = document.getElementById('top-worker-state');
  const toggleBtn = document.getElementById('btn-worker-toggle');
  if (wEl) {
    wEl.textContent = st.running ? (st.paused ? 'PAUSED' : 'RUNNING') : 'STOPPED';
    wEl.className = `tag ${st.running && !st.paused ? 'bull' : st.paused ? 'warn' : ''}`;
  }
  if (toggleBtn) {
    toggleBtn.textContent = st.running ? 'Stop Bot' : 'Start Bot';
  }

  setText('exec-heat', `${Number(rs.portfolioHeatPercent ?? 0).toFixed(2)}%`);
  setText('exec-losses', `${rs.consecutiveLosses ?? 0} / ${st.riskConfig?.maxConsecutiveLosses ?? 2}`);

  const htf = st.lastCouncilDecision;
  const htfEl = document.getElementById('exec-htf-bias');
  if (htfEl && htf) {
    htfEl.textContent = `${htf.action} (${htf.consensusScore}%)`;
    htfEl.className = `tag ${htf.action === 'BUY' ? 'bull' : htf.action === 'SELL' ? 'bear' : ''}`;
  }

  const hitlBox = document.getElementById('hitl-box');
  const hitlList = document.getElementById('hitl-list');
  if (hitlBox && hitlList) {
    const pending = (st.pendingProposals || []).filter(p => p.status === 'PENDING' && (!p.expiresAtMs || p.expiresAtMs > Date.now()));
    if (pending.length === 0) {
      hitlBox.style.display = 'none';
      hitlList.innerHTML = '';
    } else {
      hitlBox.style.display = 'block';
      hitlList.innerHTML = pending.map(p => `
        <div style="border:1px solid var(--border);border-radius:3px;padding:6px;background:var(--bg-canvas);">
          <div class="mono" style="font-weight:600;">${escHtml(p.symbol)} <span class="tag ${p.side === 'SHORT' ? 'bear' : 'bull'}">${escHtml(p.side)}</span> ${p.convictionScore ?? 0}%</div>
          <div class="muted mono" style="font-size:10px;margin:2px 0;">Entry ${fmtPrice(p.entryPrice, p.symbol)} · SL ${fmtPrice(p.stopLoss, p.symbol)} · TP ${fmtPrice(p.takeProfit, p.symbol)}</div>
          <div style="display:flex;gap:4px;margin-top:4px;">
            <button class="btn-xs btn-bull" data-hitl-id="${escHtml(p.proposalId)}" data-hitl-dec="FULL">Full</button>
            <button class="btn-xs" data-hitl-id="${escHtml(p.proposalId)}" data-hitl-dec="HALF">Half</button>
            <button class="btn-xs btn-bear" data-hitl-id="${escHtml(p.proposalId)}" data-hitl-dec="SKIP">Skip</button>
          </div>
        </div>
      `).join('');
      hitlList.querySelectorAll('[data-hitl-id]').forEach(btn => {
        btn.addEventListener('click', async () => {
          try {
            await api('/api/worker/hitl/resolve', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ proposalId: btn.dataset.hitlId, decision: btn.dataset.hitlDec })
            });
            showToast(`HITL ${btn.dataset.hitlDec} applied`, 'bull');
            void refreshWorkerStatus();
          } catch (err) {
            showToast(`HITL error: ${err.message}`, 'bear');
          }
        });
      });
    }
  }

  if (st.priceBySymbol) {
    for (const [sym, p] of Object.entries(st.priceBySymbol)) {
      const cell = document.querySelector(`[data-wl-price="${sym}"]`);
      if (cell) cell.textContent = fmtPrice(p, sym);
    }
  }

  renderDockTable();
}

function renderDockTable() {
  const thead = document.getElementById('dock-thead');
  const tbody = document.getElementById('dock-tbody');
  const st = state.workerStatus;
  if (!thead || !tbody || !st) return;

  if (state.dockTab === 'positions') {
    thead.innerHTML = '<tr><th>Symbol</th><th>Side</th><th class="num">Size</th><th class="num">Entry</th><th class="num">Mark</th><th class="num">Unrl PnL</th><th class="num">SL / TP</th><th>Strategy</th><th>Action</th></tr>';
    const pos = st.positions || [];
    tbody.innerHTML = pos.length === 0
      ? '<tr><td colspan="9" class="muted">No open positions.</td></tr>'
      : pos.map(p => {
          const mark = st.priceBySymbol?.[p.symbol] ?? p.entryPrice;
          const dir = p.side === 'SHORT' ? -1 : 1;
          const pnl = (mark - p.entryPrice) * Number(p.amount) * dir;
          const pnlPct = p.entryPrice > 0 ? ((mark - p.entryPrice) / p.entryPrice) * 100 * dir : 0;
          return `<tr>
            <td class="mono" style="font-weight:600;">${p.symbol}</td>
            <td><span class="tag ${p.side === 'SHORT' ? 'bear' : 'bull'}">${p.side || 'LONG'}</span></td>
            <td class="num mono">${Number(p.amount).toFixed(4)}</td>
            <td class="num mono">${fmtPrice(p.entryPrice, p.symbol)}</td>
            <td class="num mono">${fmtPrice(mark, p.symbol)}</td>
            <td class="num mono ${pnl >= 0 ? 'bull' : 'bear'}">${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}%)</td>
            <td class="num mono">${p.stopLoss ? fmtPrice(p.stopLoss, p.symbol) : '—'} / ${p.takeProfit ? fmtPrice(p.takeProfit, p.symbol) : '—'}</td>
            <td>${p.strategyId || '—'}</td>
            <td><button class="btn-xs btn-bear" data-close-sym="${p.symbol}">Close</button></td>
          </tr>`;
        }).join('');
    tbody.querySelectorAll('[data-close-sym]').forEach(b => {
      b.addEventListener('click', async () => {
        try {
          await api('/api/worker/position/close', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol: b.dataset.closeSym, reason: 'Closed from Dashboard' }) });
          showToast(`Closed ${b.dataset.closeSym}`, 'bull');
          void refreshWorkerStatus();
        } catch (err) {
          showToast(`Close failed: ${err.message}`, 'bear');
        }
      });
    });
  } else if (state.dockTab === 'orders') {
    thead.innerHTML = '<tr><th>Time</th><th>Symbol</th><th>Side</th><th>Status</th><th class="num">Req Price</th><th class="num">Qty</th><th>Reason</th></tr>';
    const ords = (st.orders || []).slice(-25).reverse();
    tbody.innerHTML = ords.length === 0
      ? '<tr><td colspan="7" class="muted">No orders recorded.</td></tr>'
      : ords.map(o => `<tr>
          <td class="mono sec">${fmtTime(o.createdAt)}</td>
          <td class="mono">${o.symbol}</td>
          <td>${o.side}</td>
          <td><span class="tag">${o.status}</span></td>
          <td class="num mono">${fmtPrice(o.requestedPrice, o.symbol)}</td>
          <td class="num mono">${Number(o.requestedQty).toFixed(4)}</td>
          <td class="sec">${o.rejectionReason || o.reason}</td>
        </tr>`).join('');
  } else if (state.dockTab === 'history') {
    thead.innerHTML = '<tr><th>Exit Time</th><th>Symbol</th><th>Side</th><th class="num">Entry</th><th class="num">Exit</th><th class="num">Net PnL</th><th class="num">R</th><th>Reason</th></tr>';
    const tr = (st.trades || []).slice(-30).reverse();
    tbody.innerHTML = tr.length === 0
      ? '<tr><td colspan="8" class="muted">No closed trades yet.</td></tr>'
      : tr.map(t => `<tr>
          <td class="mono sec">${fmtTime(t.exitTime)}</td>
          <td class="mono">${t.symbol || '—'}</td>
          <td><span class="tag ${t.type === 'SHORT' ? 'bear' : 'bull'}">${t.type}</span></td>
          <td class="num mono">${fmtPrice(t.entryPrice, t.symbol)}</td>
          <td class="num mono">${fmtPrice(t.exitPrice, t.symbol)}</td>
          <td class="num mono ${t.pnl >= 0 ? 'bull' : 'bear'}">${t.pnl >= 0 ? '+' : ''}$${Number(t.pnl).toFixed(2)}</td>
          <td class="num mono">${t.rMultiple != null ? Number(t.rMultiple).toFixed(2) + 'R' : '—'}</td>
          <td class="sec">${t.exitReason}</td>
        </tr>`).join('');
  } else {
    thead.innerHTML = '<tr><th>Time</th><th>Level</th><th>Message</th></tr>';
    const logs = (st.logs || []).slice(-40).reverse();
    tbody.innerHTML = logs.map(l => `<tr>
      <td class="mono sec">${fmtTime(l.timestamp)}</td>
      <td><span class="tag ${l.level === 'RISK' || l.level === 'ERROR' ? 'bear' : l.level === 'TRADE' ? 'bull' : ''}">${l.level}</span></td>
      <td class="mono">${l.message}</td>
    </tr>`).join('');
  }
}

function mapTvInterval(tf) {
  const map = { '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '2h': '120', '4h': '240', '1d': 'D', '1w': 'W' };
  return map[String(tf || '1h').toLowerCase()] || '60';
}

function renderTvPro() {
  const cont = document.getElementById('tv-pro-container');
  if (!cont || typeof window.TradingView === 'undefined') return;
  cont.innerHTML = '';
  const inst = state.activeInstrument;
  new window.TradingView.widget({
    autosize: true,
    symbol: inst?.tvSymbol || 'BINANCE:BTCUSDT',
    interval: mapTvInterval(state.timeframe),
    timezone: inst?.timezone === 'Asia/Kolkata' ? 'Asia/Kolkata' : 'Etc/UTC',
    theme: 'dark',
    style: '1',
    locale: 'en',
    container_id: 'tv-pro-container'
  });
}

// =========================================================================
// WORKSPACES 2, 3, 4, 5 DATA LOADERS
// =========================================================================
async function runScanner() {
  const tbody = document.getElementById('scanner-tbody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="7" class="muted">Scanning markets...</td></tr>';
  try {
    const res = await api(`/api/setups/scan?timeframe=${encodeURIComponent(state.timeframe)}`);
    const rows = res.setups || [];
    tbody.innerHTML = rows.map(r => `
      <tr>
        <td class="mono" style="font-weight:600;">${r.symbol}</td>
        <td><span class="tag ${r.signal === 'BUY' ? 'bull' : r.signal === 'SELL' ? 'bear' : ''}">${r.signal}</span></td>
        <td class="num mono">${fmtPrice(r.price, r.symbol)}</td>
        <td class="num mono">${r.score ?? 0}%</td>
        <td>${r.regime || '—'}</td>
        <td class="mono sec">${r.summary || '—'}</td>
        <td><button class="btn-xs" data-jump-sym="${r.symbol}">Chart</button></td>
      </tr>
    `).join('');
    tbody.querySelectorAll('[data-jump-sym]').forEach(b => b.addEventListener('click', () => {
      selectSymbol(b.dataset.jumpSym);
      switchWorkspace('trade');
    }));
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" class="bear">${err.message}</td></tr>`;
  }
}

async function loadIndia() {
  const tbody = document.getElementById('india-tbody');
  if (!tbody) return;
  try {
    const res = await api('/api/india/overview');
    const items = res.coreIndices || [];
    tbody.innerHTML = items.map(i => `
      <tr>
        <td class="mono" style="font-weight:600;">${i.name || i.id}</td>
        <td class="num mono">${Number(i.price || 0).toFixed(2)}</td>
        <td class="num mono ${(i.changePercent || 0) >= 0 ? 'bull' : 'bear'}">${(i.changePercent || 0) >= 0 ? '+' : ''}${Number(i.changePercent || 0).toFixed(2)}%</td>
        <td>${res.marketTone || '—'}</td>
        <td>${res.sessionStatus?.session || '—'}</td>
      </tr>
    `).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="bear">${err.message}</td></tr>`;
  }
}

async function loadMacroNews() {
  try {
    const snap = await api('/api/news/macro');
    setText('macro-summary', `Regime: ${snap.overallRegime} | Gold: ${snap.buckets?.gold?.bias} (${snap.buckets?.gold?.score}) | Crypto: ${snap.buckets?.crypto?.bias} (${snap.buckets?.crypto?.score}) | India: ${snap.buckets?.india?.bias} (${snap.buckets?.india?.score})`);
    const tbody = document.getElementById('macro-tbody');
    if (tbody) {
      tbody.innerHTML = (snap.headlines || []).slice(0, 20).map(h => `
        <tr>
          <td><span class="tag ${h.impactLevel === 'HIGH' ? 'bear' : ''}">${h.impactLevel}</span></td>
          <td class="mono">${h.catalyst}</td>
          <td>${h.title}</td>
          <td class="num mono">${h.goldScore}</td>
          <td class="num mono">${h.cryptoScore}</td>
          <td class="num mono">${h.indiaScore}</td>
        </tr>
      `).join('');
    }
  } catch {}
}

async function loadCouncil() {
  try {
    const c = await api(`/api/council?symbol=${encodeURIComponent(state.symbol)}&timeframe=${encodeURIComponent(state.timeframe)}`);
    setText('council-summary', `Decision: ${c.action} (${c.consensusScore}%) | Verdict: ${c.verdict} | ${c.summary || ''}`);
    const tbody = document.getElementById('council-tbody');
    if (tbody) {
      tbody.innerHTML = (c.votes || []).map(v => `
        <tr>
          <td style="font-weight:600;">${v.agent}</td>
          <td class="sec">${v.role}</td>
          <td><span class="tag ${v.vote === 'BUY' ? 'bull' : v.vote === 'SELL' ? 'bear' : ''}">${v.vote}</span></td>
          <td class="num mono">${v.confidence}%</td>
          <td class="num mono">${Number(v.weight).toFixed(2)}</td>
          <td class="sec">${v.reason}</td>
        </tr>
      `).join('');
    }
  } catch {}
}

async function runBacktest() {
  setText('q-ret', 'Running...');
  try {
    const r = await api('/api/backtest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: state.symbol, timeframe: state.timeframe, strategy: state.strategyId, limit: 500 })
    });
    setText('q-ret', `${r.totalPnlPercent >= 0 ? '+' : ''}${Number(r.totalPnlPercent).toFixed(2)}%`);
    setText('q-pf', `${Number(r.profitFactor).toFixed(2)}`);
    setText('q-dd', `${Number(r.maxDrawdownPercent).toFixed(2)}%`);
    setText('q-sharpe', `${Number(r.sharpeRatio).toFixed(2)} / ${r.totalTrades}`);
    setText('q-costs', `Fees: $${Number(r.totalFeesPaid).toFixed(2)} | Slippage: $${Number(r.totalSlippageCost).toFixed(2)}`);
    renderEquityCurve(r.equityCurve || []);
  } catch (err) {
    setText('q-ret', err.message);
  }
}

async function runWalkForward() {
  const panel = document.getElementById('wf-panel');
  const badge = document.getElementById('wf-verdict-badge');
  const summary = document.getElementById('wf-summary');
  const tbody = document.getElementById('wf-folds-tbody');
  if (panel) panel.style.display = 'block';
  if (badge) { badge.textContent = 'RUNNING...'; badge.className = 'tag warn'; }
  if (summary) summary.textContent = `Running 4-fold walk-forward validation on ${state.symbol} (${state.timeframe})...`;
  try {
    const r = await api('/api/backtest/walkforward', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: state.symbol, timeframe: state.timeframe, strategy: state.strategyId, limit: 1200, folds: 4 })
    });
    const passed = Boolean(r.passed ?? r.robust ?? (Number(r.outOfSampleProfitFactor ?? r.avgTestProfitFactor ?? 0) >= 1.1));
    if (badge) {
      badge.textContent = passed ? 'PASS (OOS ROBUST)' : 'FAIL (OVERFIT RISK)';
      badge.className = `tag ${passed ? 'bull' : 'bear'}`;
    }
    const avgPf = Number(r.outOfSampleProfitFactor ?? r.avgTestProfitFactor ?? 0).toFixed(2);
    const avgRet = Number(r.outOfSampleReturnPercent ?? r.avgTestReturnPercent ?? 0).toFixed(2);
    const folds = Array.isArray(r.folds) ? r.folds : [];
    if (summary) {
      summary.textContent = `OOS Avg PF: ${avgPf} | OOS Avg Return: ${avgRet}% | Folds: ${folds.length} | ${r.verdict || r.summary || ''}`;
    }
    if (tbody) {
      tbody.innerHTML = folds.length === 0
        ? '<tr><td colspan="6" class="muted">No fold breakdown returned.</td></tr>'
        : folds.map((f, idx) => `
          <tr>
            <td class="mono">Fold ${f.fold ?? idx + 1}</td>
            <td class="num mono">${Number(f.trainProfitFactor ?? f.inSample?.profitFactor ?? 0).toFixed(2)}</td>
            <td class="num mono">${Number(f.testProfitFactor ?? f.outOfSample?.profitFactor ?? 0).toFixed(2)}</td>
            <td class="num mono ${(f.testReturnPercent ?? f.outOfSample?.totalPnlPercent ?? 0) >= 0 ? 'bull' : 'bear'}">${Number(f.testReturnPercent ?? f.outOfSample?.totalPnlPercent ?? 0).toFixed(2)}%</td>
            <td class="num mono">${Number(f.testMaxDrawdownPercent ?? f.outOfSample?.maxDrawdownPercent ?? 0).toFixed(2)}%</td>
            <td class="num mono">${f.testTrades ?? f.outOfSample?.totalTrades ?? 0}</td>
          </tr>
        `).join('');
    }
    showToast(`Walk-Forward CV complete (OOS PF ${avgPf})`, passed ? 'bull' : 'warn');
  } catch (err) {
    if (badge) { badge.textContent = 'ERROR'; badge.className = 'tag bear'; }
    if (summary) summary.textContent = err.message;
    showToast(`Walk-Forward failed: ${err.message}`, 'bear');
  }
}

function renderEquityCurve(curve) {
  const cont = document.getElementById('equity-chart-container');
  if (!cont || typeof window.LightweightCharts === 'undefined' || curve.length === 0) return;
  const LW = window.LightweightCharts;
  if (!state.equityChart) {
    state.equityChart = LW.createChart(cont, {
      width: Math.max(300, cont.clientWidth || 700),
      height: 220,
      layout: { background: { type: LW.ColorType.Solid, color: '#0B0E11' }, textColor: '#848E9C', fontFamily: "'JetBrains Mono', monospace", fontSize: 11 },
      grid: { vertLines: { color: '#161B22' }, horzLines: { color: '#161B22' } },
      rightPriceScale: { borderColor: '#1E2530' },
      timeScale: { borderColor: '#1E2530', timeVisible: true }
    });
    state.equitySeries = state.equityChart.addSeries(LW.AreaSeries, {
      lineColor: '#0ECB81',
      topColor: 'rgba(14, 203, 129, 0.25)',
      bottomColor: 'rgba(14, 203, 129, 0.02)',
      lineWidth: 2
    });
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(entries => {
        const w = Math.floor(entries[0]?.contentRect?.width || 0);
        if (w > 100 && state.equityChart) state.equityChart.applyOptions({ width: w });
      }).observe(cont);
    }
  }
  const raw = curve
    .map(p => ({ time: Math.floor(Number(p.timestamp) / 1000), value: Number(p.equity) }))
    .filter(p => p.time > 0 && Number.isFinite(p.value))
    .sort((a, b) => a.time - b.time);
  const dedup = [];
  for (const pt of raw) {
    if (dedup.length > 0 && dedup[dedup.length - 1].time === pt.time) {
      dedup[dedup.length - 1] = pt;
    } else {
      dedup.push(pt);
    }
  }
  if (dedup.length === 0) return;
  state.equitySeries.setData(dedup);
  state.equityChart.timeScale().fitContent();
}

async function runLossAutopsy() {
  try {
    const [data, expData, mlData] = await Promise.all([
      api('/api/analytics/loss-audit'),
      api('/api/analytics/expectancy-autopsy').catch(() => null),
      api('/api/ml/status').catch(() => null)
    ]);
    if (expData) {
      const st = expData.stats || {};
      const sh = expData.shadows || {};
      const armed = (expData.armedRetestOrders || []).filter(o => o.symbol === state.symbol);
      state.chartEngine?.setArmedZones(armed);
      setText('exec-retest-count', String((expData.armedRetestOrders || []).length));
      const ov = sh.overall || {};
      setText('exp-badge', `${st.totals?.trades ?? 0} TRADES | ${sh.total ?? 0} SHADOW`);
      setText('exp-shadow-summary', `Shadow Counterfactuals: Open ${sh.open ?? 0} | Resolved ${sh.resolved ?? 0} | TP ${ov.tp ?? 0} | SL ${ov.sl ?? 0} | Expired ${ov.expired ?? 0} | Avg Shadow R: ${ov.avgR != null ? Number(ov.avgR).toFixed(2) + 'R' : '—'}`);
      const eb = document.getElementById('exp-buckets-tbody');
      if (eb) {
        const rows = st.buckets || [];
        eb.innerHTML = rows.length === 0
          ? '<tr><td colspan="6" class="muted">No graded closed trades logged yet.</td></tr>'
          : rows.map(b => `
            <tr>
              <td class="mono">${b.key}</td>
              <td class="num mono">${b.trades}</td>
              <td class="num mono">${(Number(b.winRate || 0) * 100).toFixed(1)}%</td>
              <td class="num mono ${Number(b.avgR) >= 0 ? 'bull' : 'bear'}">${Number(b.avgR || 0).toFixed(2)}R</td>
              <td class="num mono">${b.profitFactor != null ? Number(b.profitFactor).toFixed(2) : '—'}</td>
              <td>${b.disabled ? `<span class="tag bear">DISABLED</span> <button class="btn-xs" onclick="window.__reEnableBucket && window.__reEnableBucket('${b.key.replace(/'/g, '')}')">Enable</button>` : '<span class="tag bull">ACTIVE</span>'}</td>
            </tr>
          `).join('');
      }
    }
    if (mlData) {
      const d = mlData.lastDecision;
      setText('exec-ml-gate', mlData.enabled ? (mlData.healthy ? (d ? `${d.approve ? 'OK' : 'VETO'} ${(d.winProbability * 100).toFixed(0)}%` : 'ONLINE') : 'OFFLINE') : 'STANDBY');
    }
    const a = data.audit || {};
    setText('autopsy-badge', `${a.losingTrades ?? 0} LOSSES / ${a.totalTrades ?? 0} TRADES`);
    setText('autopsy-summary', `Expectancy: ${Number(a.expectancyR ?? 0).toFixed(2)}R ($${Number(a.expectancyUsd ?? 0).toFixed(2)}) | Cost Drag: $${Number(a.totalCostDrag ?? 0).toFixed(2)} | ${(a.recommendations || [])[0] || ''}`);
    const tbody = document.getElementById('autopsy-tbody');
    if (tbody) {
      const rows = a.worstLosses || [];
      tbody.innerHTML = rows.length === 0
        ? '<tr><td colspan="8" class="muted">No losing trades recorded.</td></tr>'
        : rows.map(it => `
          <tr>
            <td class="mono">${it.symbol} ${it.timeframe}</td>
            <td>${it.strategyId}</td>
            <td>${it.session} / ${it.regime}</td>
            <td><span class="tag">${it.cause}</span></td>
            <td class="num mono bear">$${Number(it.netPnl).toFixed(2)} (${Number(it.rMultiple).toFixed(2)}R)</td>
            <td class="num mono">$${Number(it.totalCost).toFixed(2)}</td>
            <td class="num mono">+${Number(it.mfePercent).toFixed(2)}% / -${Number(it.maePercent).toFixed(2)}%</td>
            <td class="sec">${it.diagnosis}</td>
          </tr>
        `).join('');
    }
  } catch {}
}

window.__reEnableBucket = async key => {
  await api('/api/analytics/expectancy-reenable', { method: 'POST', body: JSON.stringify({ key }) }).catch(() => {});
  void runLossAutopsy();
};

function updatePreTradeRiskPreview(sig) {
  const el = document.getElementById('exec-risk-preview');
  if (!el) return;
  const riskPct = Number(document.getElementById('entry-plan-risk')?.value || 0.5);
  const eqText = document.getElementById('exec-equity')?.textContent || '$10000';
  const eq = Number(eqText.replace(/[^0-9.]/g, '')) || 10000;
  const riskUsd = eq * (riskPct / 100);
  const entry = Number(sig?.price || state.lastPrice || 0);
  const sl = Number(sig?.stopLoss || 0);
  const tp = Number(sig?.takeProfit || 0);
  if (!(entry > 0) || !(sl > 0)) {
    el.textContent = `Risk Preview (${riskPct}% = $${riskUsd.toFixed(2)}): waiting for active SL/TP`;
    return;
  }
  const stopDist = Math.abs(entry - sl);
  const qty = stopDist > 0 ? riskUsd / stopDist : 0;
  const feeEst = qty * entry * 0.0014;
  const rawRr = tp > 0 && stopDist > 0 ? Math.abs(tp - entry) / stopDist : 0;
  const netRr = stopDist > 0 && tp > 0 ? (Math.abs(tp - entry) * qty - feeEst) / (riskUsd + feeEst) : 0;
  el.textContent = `Risk ${riskPct}% ($${riskUsd.toFixed(2)}) · Qty ${qty.toFixed(4)} · Est Fee $${feeEst.toFixed(2)} · Gross ${rawRr.toFixed(2)}R / Net ${netRr.toFixed(2)}R`;
}

async function loadSystemHealth() {
  try {
    const [parity, risk] = await Promise.all([
      api(`/api/data/parity-check?symbol=${encodeURIComponent(state.symbol)}&timeframe=${encodeURIComponent(state.timeframe)}`),
      api('/api/worker/risk').catch(() => ({}))
    ]);
    setText('sys-parity-status', parity.parityStatus);
    const pb = document.getElementById('sys-parity-body');
    if (pb) {
      pb.innerHTML = `
        Canonical ID: ${parity.canonicalId}<br/>
        CCXT Symbol: ${parity.ccxtSymbol} | TV Symbol: ${parity.tvSymbol}<br/>
        Precision: ${parity.pricePrecision}dp (Tick ${parity.tickSize}) | TZ: ${parity.timezone}<br/>
        Latency: ${parity.feedLatencyMs} ms | Gap Count: ${parity.gapCount} | Stale: ${parity.stale}
      `;
    }
    const rb = document.getElementById('sys-risk-body');
    if (rb && risk.config) {
      const c = risk.config;
      rb.innerHTML = `
        Risk/Trade: ${c.riskPerTradePercent}% (DD Throttle: ${c.drawdownThrottleRiskPercent ?? 0.25}% @ ${c.drawdownThrottleTriggerPercent ?? 3}% DD)<br/>
        Max Daily Loss: -${c.maxDailyLossPercent}% (Auto-Flatten + Lockout)<br/>
        Max Consecutive Losses: ${c.maxConsecutiveLosses} | Max/Symbol/Day: ${c.maxDailyTradesPerSymbol ?? 3}<br/>
        Min R:R: 1:${c.minRiskRewardRatio} | Correlated Cap: ${c.maxCorrelatedRiskPercent ?? 1.0}%
      `;
    }
    const tbody = document.getElementById('sys-instruments-tbody');
    if (tbody) {
      tbody.innerHTML = state.instruments.map(i => `
        <tr>
          <td class="mono">${i.canonicalId}</td>
          <td class="mono" style="font-weight:600;">${i.displaySymbol}</td>
          <td>${i.marketType}</td>
          <td class="mono">${i.ccxtSymbol}</td>
          <td class="mono">${i.tvSymbol}</td>
          <td class="num mono">${i.tickSize}</td>
          <td class="num mono">${i.pricePrecision}</td>
          <td>${i.timezone}</td>
        </tr>
      `).join('');
    }
  } catch {}
}

// =========================================================================
// CMD+K / CTRL+K COMMAND PALETTE
// =========================================================================
function initCommandPalette() {
  const backdrop = document.getElementById('cmd-backdrop');
  const input = document.getElementById('cmd-input');
  const list = document.getElementById('cmd-list');
  if (!backdrop || !input || !list) return;

  let currentItems = [];
  let selectedIdx = 0;

  const open = () => {
    backdrop.classList.add('open');
    input.value = '';
    selectedIdx = 0;
    render('');
    input.focus();
  };
  const close = () => backdrop.classList.remove('open');

  const highlight = () => {
    list.querySelectorAll('.cmd-item').forEach((el, idx) => {
      el.classList.toggle('selected', idx === selectedIdx);
    });
  };

  const render = q => {
    const query = q.trim().toLowerCase();
    currentItems = [
      ...state.instruments.map(i => ({ label: `${i.displaySymbol} — ${i.marketType}`, badge: i.tvSymbol || 'SYM', run: () => selectSymbol(i.displaySymbol) })),
      ...['1m', '5m', '15m', '1h', '4h', '1d'].map(tf => ({ label: `Timeframe ${tf.toUpperCase()}`, badge: 'TF', run: () => setTimeframe(tf) })),
      { label: 'Emergency Kill Switch (Stop & Flatten)', badge: 'RISK', run: () => api('/api/worker/emergency-stop', { method: 'POST' }).then(() => { showToast('Emergency Kill Switch triggered', 'bear'); return refreshWorkerStatus(); }).catch(err => showToast(err.message, 'bear')) }
    ].filter(it => !query || it.label.toLowerCase().includes(query) || String(it.badge).toLowerCase().includes(query)).slice(0, 12);

    selectedIdx = 0;
    list.innerHTML = currentItems.map((it, idx) => `
      <div class="cmd-item ${idx === 0 ? 'selected' : ''}" data-idx="${idx}">
        <span>${escHtml(it.label)}</span>
        <span class="tag">${escHtml(it.badge)}</span>
      </div>
    `).join('');

    list.querySelectorAll('.cmd-item').forEach((el, idx) => {
      el.addEventListener('click', () => {
        currentItems[idx]?.run();
        close();
      });
    });
  };

  document.getElementById('btn-cmd-k')?.addEventListener('click', open);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });
  input.addEventListener('input', () => render(input.value));
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' && currentItems.length > 0) {
      e.preventDefault();
      selectedIdx = (selectedIdx + 1) % currentItems.length;
      highlight();
    } else if (e.key === 'ArrowUp' && currentItems.length > 0) {
      e.preventDefault();
      selectedIdx = (selectedIdx - 1 + currentItems.length) % currentItems.length;
      highlight();
    } else if (e.key === 'Enter' && currentItems.length > 0) {
      e.preventDefault();
      currentItems[selectedIdx]?.run();
      close();
    }
  });
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      backdrop.classList.contains('open') ? close() : open();
    } else if (e.key === 'Escape' && backdrop.classList.contains('open')) {
      close();
    }
  });
}

function setTimeframe(tf) {
  state.timeframe = tf;
  document.querySelectorAll('#tf-buttons button').forEach(b => b.classList.toggle('active', b.dataset.tf === tf));
  void loadMarket();
  void checkParity();
  connectStream();
  if (state.chartMode === 'tv') renderTvPro();
  if (state.brainActive) void BrainVortex.fetchInitialState(state.symbol, tf);
}

// =========================================================================
// BOOTSTRAP
// =========================================================================
async function loadBrainHistory() {
  const host = document.getElementById('brain-replay-list');
  if (!host) return;
  try {
    const res = await api('/api/brain/history?limit=25');
    const cycles = res.cycles || [];
    if (cycles.length === 0) {
      host.innerHTML = '<span class="mono muted" style="font-size:11px;">No decision cycles yet — click Simulate Cycle (TEST SIM).</span>';
      return;
    }
    host.innerHTML = cycles.slice(0, 12).map((c, idx) => `
      <button type="button" class="btn-xs" data-replay-idx="${idx}" title="Replay ${c.symbol} (${c.outcome})">
        <span class="${c.outcome === 'APPROVED' ? 'bull' : c.outcome === 'VETOED' ? 'warn' : 'sec'}">${c.outcome}</span>
        ${c.symbol} (${c.pulses?.length ?? 0})
      </button>
    `).join('');
    host.querySelectorAll('[data-replay-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const c = cycles[Number(btn.dataset.replayIdx)];
        const spd = Number(document.getElementById('brain-replay-speed')?.value || 1);
        state.brainViz?.replayCycle(c, spd);
      });
    });
  } catch {}
}

function renderBrainNodeInspector(node) {
  const body = document.getElementById('brain-inspector-body');
  if (!body || !node) return;
  const outs = (node.outputs || []).map(o =>
    `<div style="border-top:1px solid var(--border);padding:4px 0;">
      <div class="sec">${o.symbol} · ${o.signalType} (${o.confidence}%)</div>
      <div>${o.reason}</div>
    </div>`
  ).join('') || '<div class="muted">No pulses recorded yet for this node.</div>';
  body.innerHTML = `
    <div style="font-weight:700;color:#E6EDF3;margin-bottom:4px;">${node.label} <span class="tag">${node.role}</span></div>
    <div class="kv-row"><span class="sec">Weight</span><span>${Number(node.lastWeight).toFixed(2)}</span></div>
    <div class="kv-row"><span class="sec">Confidence</span><span>${node.lastConfidence}%</span></div>
    <div class="kv-row"><span class="sec">Avg Latency</span><span>${Number(node.avgLatencyMs).toFixed(2)} ms</span></div>
    <div class="kpi-label" style="margin-top:8px;">Last 5 Outputs</div>
    ${outs}
  `;
}

async function bootstrap() {
  state.chartEngine = new ProChartEngine(document.getElementById('lw-chart-container'), {
    onCrosshairMove: bar => {
      setText('ohlc-readout', `O ${fmtPrice(bar.open)}  H ${fmtPrice(bar.high)}  L ${fmtPrice(bar.low)}  C ${fmtPrice(bar.close)}`);
    }
  });

  document.querySelectorAll('.rail-tab').forEach(b => {
    b.addEventListener('click', () => {
      if (b.dataset.jump) {
        window.switchAppView(b.dataset.jump);
        document.querySelectorAll('.rail-tab').forEach(x => x.classList.toggle('active', x === b));
      } else if (b.dataset.ws) {
        switchWorkspace(b.dataset.ws);
      }
    });
  });
  bindSubtabs('markets-subtabs');
  bindSubtabs('intel-subtabs');
  bindSubtabs('system-subtabs');

  document.getElementById('tf-buttons')?.addEventListener('click', e => {
    const btn = e.target.closest('button[data-tf]');
    if (btn) setTimeframe(btn.dataset.tf);
  });

  document.getElementById('btn-chart-lw')?.addEventListener('click', () => {
    state.chartMode = 'lw';
    document.getElementById('btn-chart-lw').classList.add('active');
    document.getElementById('btn-chart-tv').classList.remove('active');
    document.getElementById('btn-chart-of')?.classList.remove('active');
    document.getElementById('lw-chart-container').style.display = 'block';
    document.getElementById('tv-pro-container').style.display = 'none';
    const ofEl = document.getElementById('view-orderflow');
    if (ofEl) { ofEl.style.display = 'none'; ofEl.classList.remove('active'); }
    state.chartEngine?.setPaused(state.workspace !== 'trade');
  });

  document.getElementById('btn-chart-tv')?.addEventListener('click', () => {
    state.chartMode = 'tv';
    document.getElementById('btn-chart-tv').classList.add('active');
    document.getElementById('btn-chart-lw').classList.remove('active');
    document.getElementById('btn-chart-of')?.classList.remove('active');
    document.getElementById('lw-chart-container').style.display = 'none';
    document.getElementById('tv-pro-container').style.display = 'block';
    const ofEl = document.getElementById('view-orderflow');
    if (ofEl) { ofEl.style.display = 'none'; ofEl.classList.remove('active'); }
    state.chartEngine?.setPaused(true);
    renderTvPro();
  });

  document.getElementById('btn-chart-of')?.addEventListener('click', () => {
    state.chartMode = 'of';
    document.getElementById('btn-chart-of').classList.add('active');
    document.getElementById('btn-chart-lw').classList.remove('active');
    document.getElementById('btn-chart-tv').classList.remove('active');
    document.getElementById('lw-chart-container').style.display = 'none';
    document.getElementById('tv-pro-container').style.display = 'none';
    const ofEl = document.getElementById('view-orderflow');
    if (ofEl) {
      ofEl.style.display = 'block';
      ofEl.classList.add('active');
    }
    state.chartEngine?.setPaused(true);
    window.OrderFlowTerminal?.init(state.symbol);
  });

  const toggleChartFs = forceOff => {
    const panel = document.querySelector('#ws-trade .chart-column') || document.querySelector('#ws-trade .chart-panel');
    if (!panel) return;
    const on = forceOff === true ? false : !panel.classList.contains('is-fullscreen');
    panel.classList.toggle('is-fullscreen', on);
    const btn = document.getElementById('btn-chart-fullscreen');
    if (btn) btn.textContent = on ? '✕ Exit' : '⛶ Full';
    setTimeout(() => {
      state.chartEngine?.resize();
      if (state.chartMode === 'of') window.OrderFlowTerminal?.refresh();
    }, 45);
  };
  document.getElementById('btn-chart-fullscreen')?.addEventListener('click', () => toggleChartFs());
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') toggleChartFs(true);
  });

  document.getElementById('dock-tabs')?.addEventListener('click', e => {
    const btn = e.target.closest('button[data-dock]');
    if (!btn) return;
    state.dockTab = btn.dataset.dock;
    document.querySelectorAll('#dock-tabs button').forEach(b => b.classList.toggle('active', b === btn));
    renderDockTable();
  });

  document.getElementById('btn-toggle-dock')?.addEventListener('click', () => {
    const dock = document.getElementById('bottom-dock');
    const collapsed = dock.classList.toggle('collapsed');
    setText('btn-toggle-dock', collapsed ? 'Expand' : 'Collapse');
  });

  const runAction = async (fn, okMsg) => {
    try {
      const res = await fn();
      if (okMsg) showToast(okMsg, 'bull');
      void refreshWorkerStatus();
      return res;
    } catch (err) {
      showToast(`Error: ${err.message}`, 'bear');
    }
  };

  document.getElementById('btn-worker-toggle')?.addEventListener('click', () => {
    const stopping = Boolean(state.workerStatus?.running);
    return runAction(() => api(stopping ? '/api/worker/stop' : '/api/worker/start', { method: 'POST' }), stopping ? 'Trading worker stopped' : 'Trading worker started');
  });
  document.getElementById('btn-emergency-stop')?.addEventListener('click', () =>
    runAction(() => api('/api/worker/emergency-stop', { method: 'POST' }), 'Emergency Kill Switch activated — positions flattened')
  );
  document.getElementById('btn-reset-breaker')?.addEventListener('click', () =>
    runAction(() => api('/api/worker/reset-breaker', { method: 'POST' }), 'Risk circuit breaker unlocked')
  );
  document.getElementById('btn-buy-paper')?.addEventListener('click', () =>
    runAction(() => api('/api/webhook/tradingview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol: state.symbol, action: 'BUY', timeframe: state.timeframe }) }), `LONG order submitted for ${state.symbol}`)
  );
  document.getElementById('btn-sell-paper')?.addEventListener('click', () =>
    runAction(() => api('/api/webhook/tradingview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol: state.symbol, action: 'SELL', timeframe: state.timeframe }) }), `SHORT order submitted for ${state.symbol}`)
  );
  document.getElementById('btn-tick-once')?.addEventListener('click', () =>
    runAction(() => api('/api/worker/tick', { method: 'POST' }), 'Evaluation tick completed')
  );
  document.getElementById('btn-close-all')?.addEventListener('click', () =>
    runAction(() => api('/api/worker/close-all', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'Flattened from Dashboard' }) }), 'All open positions flattened')
  );

  document.getElementById('btn-run-scan')?.addEventListener('click', runScanner);
  document.getElementById('btn-load-india')?.addEventListener('click', loadIndia);
  document.getElementById('btn-refresh-news')?.addEventListener('click', loadMacroNews);
  document.getElementById('btn-refresh-council')?.addEventListener('click', loadCouncil);
  document.getElementById('btn-run-backtest')?.addEventListener('click', runBacktest);
  document.getElementById('btn-run-wf')?.addEventListener('click', runWalkForward);
  document.getElementById('btn-run-autopsy')?.addEventListener('click', runLossAutopsy);
  document.getElementById('btn-refresh-system')?.addEventListener('click', loadSystemHealth);

  document.getElementById('btn-dex-audit')?.addEventListener('click', async () => {
    const mint = document.getElementById('dex-mint-input')?.value?.trim();
    if (!mint) return;
    setText('dex-audit-out', 'Auditing Solana mint...');
    try {
      const r = await api(`/api/dex/analyze?mint=${encodeURIComponent(mint)}`);
      setText('dex-audit-out', JSON.stringify(r, null, 2));
    } catch (err) {
      setText('dex-audit-out', err.message);
    }
  });

  const sendChatMessage = async () => {
    const input = document.getElementById('chat-input');
    const hist = document.getElementById('chat-history');
    const msg = input?.value?.trim();
    if (!msg || !hist) return;
    input.value = '';
    hist.innerHTML += `<div><strong class="bull">YOU:</strong> ${escHtml(msg)}</div>`;
    hist.scrollTop = hist.scrollHeight;
    try {
      const r = await api('/api/chat/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: msg, symbol: state.symbol, timeframe: state.timeframe }) });
      const replyText = r.reply || r.answer || JSON.stringify(r);
      hist.innerHTML += `<div style="margin-bottom:8px;white-space:pre-wrap;"><strong class="sec">AI:</strong> ${escHtml(replyText)}</div>`;
      hist.scrollTop = hist.scrollHeight;
    } catch (err) {
      hist.innerHTML += `<div class="bear">Error: ${escHtml(err.message)}</div>`;
      hist.scrollTop = hist.scrollHeight;
    }
  };
  document.getElementById('btn-chat-send')?.addEventListener('click', sendChatMessage);
  document.getElementById('chat-input')?.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendChatMessage();
    }
  });

  initCommandPalette();
  await loadInstrumentsAndStrategies();
  await Promise.all([loadMarket(), checkParity(), refreshWorkerStatus()]);
  connectStream();
  setInterval(() => {
    if (document.visibilityState !== 'hidden') void refreshWorkerStatus();
  }, 10000);
}

void bootstrap();
