/* Indian Market Intelligence Engine — Frontend Controller */
(function () {
  const TABS = [
    { id: 'overview', label: '1. Market Overview' },
    { id: 'nifty_intel', label: '★ NIFTY Constituents Intel' },
    { id: 'nifty50', label: '2. NIFTY 50' },
    { id: 'sensex', label: '3. SENSEX' },
    { id: 'banknifty', label: '4. Bank NIFTY' },
    { id: 'sector_indices', label: '5. Sector Indices' },
    { id: 'all_indices', label: '6. All Indices' },
    { id: 'stocks', label: '7. Stocks Explorer' },
    { id: 'breadth', label: '8. Market Breadth' },
    { id: 'contributions', label: '9. Index Contributions' },
    { id: 'rotation', label: '10. Sector Rotation' },
    { id: 'banking', label: '11. Banking Intel' },
    { id: 'institutional', label: '12. FII/DII Activity' },
    { id: 'options', label: '13. Options Intel' },
    { id: 'global', label: '14. Global Markets' },
    { id: 'calendar', label: '15. Economic Calendar' },
    { id: 'news', label: '16. News Intel' },
    { id: 'technicals', label: '17. Technical Analysis' },
    { id: 'regime', label: '18. Market Regime' },
    { id: 'ai_agent', label: '19. AI Intelligence' },
    { id: 'agent_comm', label: '20. Agent Comm & Alerts' }
  ];

  const state = {
    initialized: false,
    activeTab: 'overview',
    sortKey: 'indexWeight',
    sortDir: -1,
    stockFilter: '',
    overviewChartSym: 'NIFTY50',
    overviewChartTf: '15m',
    techSymbol: 'NIFTY50',
    techTimeframe: '1h',
    derivSymbol: 'NIFTY',
    contribIndex: 'NIFTY50',
    niftySectorFilter: 'ALL',
    niftyReplayIdx: -1,
    techChart: null,
    liveEnabled: true,
    liveTimer: null,
    isFetching: false,
    lastPrices: {}
  };

  function jumpToTerminal(sym) {
    if (typeof window.selectScannedAsset === 'function') {
      window.selectScannedAsset(sym);
    }
  }

  function jumpToOrderFlow(sym) {
    if (typeof window.switchAppView === 'function') {
      window.switchAppView('orderflow');
    } else {
      const btn = document.querySelector('.rail-tab[data-jump="orderflow"]') || document.getElementById('btn-chart-of');
      if (btn) btn.click();
    }
    if (window.OrderFlowTerminal) {
      window.OrderFlowTerminal.selectSymbol(sym);
    }
  }

  function setupChartCanvas(canvasId, height = 220) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return null;
    const w = Math.max(280, Math.floor(canvas.parentElement?.clientWidth || canvas.clientWidth || 560));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, height);
    return { ctx, w, h: height };
  }

  function drawSignedBarCanvas(canvasId, items, height = 220, unit = '%') {
    const setup = setupChartCanvas(canvasId, height);
    if (!setup || !items.length) return;
    const { ctx, w, h } = setup;
    const pad = { l: 44, r: 12, t: 16, b: 42 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const vals = items.map(i => Number(i.value || 0));
    const minV = Math.min(0, ...vals);
    const maxV = Math.max(0.01, ...vals);
    const span = Math.max(0.01, maxV - minV);
    const zeroY = pad.t + (maxV / span) * ph;

    ctx.strokeStyle = 'rgba(148,163,184,0.25)';
    ctx.beginPath();
    ctx.moveTo(pad.l, zeroY);
    ctx.lineTo(w - pad.r, zeroY);
    ctx.stroke();

    const step = pw / items.length;
    const barW = Math.max(6, Math.min(34, step * 0.68));
    ctx.font = '10px "JetBrains Mono", monospace';

    items.forEach((it, idx) => {
      const v = Number(it.value || 0);
      const x = pad.l + idx * step + (step - barW) / 2;
      const yVal = pad.t + ((maxV - v) / span) * ph;
      const top = Math.min(zeroY, yVal);
      const bh = Math.max(2, Math.abs(zeroY - yVal));
      ctx.fillStyle = v >= 0 ? 'rgba(16,185,129,0.78)' : 'rgba(244,63,94,0.78)';
      ctx.fillRect(x, top, barW, bh);

      ctx.fillStyle = '#cbd5e1';
      ctx.textAlign = 'center';
      const lbl = String(it.label || '').slice(0, 10);
      ctx.save();
      ctx.translate(x + barW / 2, h - 26);
      ctx.rotate(-0.35);
      ctx.fillText(lbl, 0, 0);
      ctx.restore();

      ctx.fillStyle = v >= 0 ? '#6ee7b7' : '#fda4af';
      ctx.fillText(`${v >= 0 ? '+' : ''}${v.toFixed(1)}${unit}`, x + barW / 2, Math.max(pad.t + 10, top - 3));
    });

    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText(`${maxV.toFixed(1)}${unit}`, pad.l - 4, pad.t + 9);
    ctx.fillText(`${minV.toFixed(1)}${unit}`, pad.l - 4, pad.t + ph);
  }

  function renderLightweightIndexChart(containerId, candles, opts = {}) {
    const el = document.getElementById(containerId);
    if (!el || !window.LightweightCharts || !candles?.length) return null;
    el.innerHTML = '';
    const height = opts.height || 300;
    const chart = window.LightweightCharts.createChart(el, {
      layout: { background: { color: 'transparent' }, textColor: '#94a3b8' },
      grid: { vertLines: { color: 'rgba(148,163,184,0.08)' }, horzLines: { color: 'rgba(148,163,184,0.08)' } },
      width: el.clientWidth || 720,
      height,
      timeScale: { timeVisible: true, secondsVisible: false }
    });
    const series = chart.addCandlestickSeries({
      upColor: '#10b981', downColor: '#ef4444', borderVisible: false, wickUpColor: '#10b981', wickDownColor: '#ef4444'
    });
    const dedup = [];
    let lastT = -1;
    for (const c of candles) {
      const t = Math.floor(c.timestamp / 1000);
      if (t <= lastT) continue;
      lastT = t;
      dedup.push({ time: t, open: c.open, high: c.high, low: c.low, close: c.close });
    }
    series.setData(dedup);

    if (opts.showVolume !== false) {
      const volSeries = chart.addHistogramSeries({
        priceFormat: { type: 'volume' },
        priceScaleId: '',
        color: 'rgba(56, 189, 248, 0.35)'
      });
      chart.priceScale('').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
      volSeries.setData(candles.filter((c, i, arr) => i === 0 || Math.floor(c.timestamp / 1000) > Math.floor(arr[i - 1].timestamp / 1000)).map(c => ({
        time: Math.floor(c.timestamp / 1000),
        value: c.volume || 0,
        color: c.close >= c.open ? 'rgba(16,185,129,0.32)' : 'rgba(244,63,94,0.32)'
      })));
    }

    if (Array.isArray(opts.overlays)) {
      for (const ov of opts.overlays) {
        if (!ov.data?.length) continue;
        const line = chart.addLineSeries({ color: ov.color, lineWidth: ov.width || 1.5, title: ov.title || '' });
        line.setData(ov.data);
      }
    }
    chart.timeScale().fitContent();
    return chart;
  }

  function fmt(val, dec = 2) {
    if (val == null || !Number.isFinite(Number(val))) return '—';
    return Number(val).toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function fmtPct(val) {
    if (val == null || !Number.isFinite(Number(val))) return '—';
    const n = Number(val);
    return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
  }

  function clsPct(val) {
    if (val == null) return 'neu';
    return Number(val) > 0 ? 'pos' : Number(val) < 0 ? 'neg' : 'neu';
  }

  async function apiGet(path) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await fetch(`${path}${sep}_t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function apiPost(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function renderSubnav() {
    const nav = document.getElementById('india-subnav');
    if (!nav) return;
    nav.innerHTML = TABS.map(
      t => `<button class="india-tab-btn ${state.activeTab === t.id ? 'active' : ''}" data-india-tab="${t.id}">${t.label}</button>`
    ).join('');
    nav.querySelectorAll('[data-india-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.dataset.indiaTab;
        renderSubnav();
        void loadActiveTab();
      });
    });
  }

  function setContent(html) {
    const el = document.getElementById('india-content');
    if (el) el.innerHTML = html;
  }

  async function loadOverview() {
    const [data, chartRes] = await Promise.all([
      apiGet('/api/india/overview'),
      apiGet(`/api/india/technicals?symbol=${encodeURIComponent(state.overviewChartSym)}&timeframe=${encodeURIComponent(state.overviewChartTf)}`).catch(() => null)
    ]);
    const pill = document.getElementById('india-session-pill');
    if (pill) {
      pill.textContent = `${data.nseSession.session} · ${data.nseSession.istTime} IST`;
      pill.classList.toggle('closed', !data.nseSession.isOpen);
    }

    const cards = data.coreIndices
      .map(idx => {
        const prevVal = state.lastPrices[idx.id];
        let flashCls = '';
        if (prevVal != null && idx.value != null && idx.value !== prevVal) {
          flashCls = idx.value > prevVal ? 'tick-up' : 'tick-down';
        }
        if (idx.value != null) state.lastPrices[idx.id] = idx.value;
        return `
        <div class="india-card ${flashCls}">
          <div class="india-card-title">
            <span>${idx.name} (${idx.exchange})</span>
            <span class="india-badge">${idx.attribution.freshness}</span>
          </div>
          <div class="india-metric">${fmt(idx.value)}</div>
          <div class="india-sub ${clsPct(idx.changePercent)}">
            ${idx.change != null ? `${idx.change >= 0 ? '+' : ''}${fmt(idx.change)}` : '—'} (${fmtPct(idx.changePercent)})
          </div>
          <div class="india-sub">O: ${fmt(idx.open)} | Prev: ${fmt(idx.previousClose)}</div>
          <div class="india-sub">H/L: ${fmt(idx.dayHigh)} / ${fmt(idx.dayLow)}</div>
          <div style="display:flex;gap:5px;margin-top:8px;">
            <button type="button" class="chip-btn" data-india-chart-pick="${idx.id}" style="font-size:10px;padding:2px 6px;">📈 Chart</button>
            <button type="button" class="chip-btn" data-india-of-jump="${idx.id}" style="font-size:10px;padding:2px 6px;">⚡ Order Flow</button>
            <button type="button" class="chip-btn" data-india-term-jump="${idx.id}" style="font-size:10px;padding:2px 6px;">Terminal</button>
          </div>
        </div>
      `;
      })
      .join('');

    const b = data.breadthSummary;
    const totalB = Math.max(1, (b.advances || 0) + (b.declines || 0) + (b.unchanged || 0));
    const advW = Math.round(((b.advances || 0) / totalB) * 100);
    const decW = Math.round(((b.declines || 0) / totalB) * 100);

    setContent(`
      <div class="india-grid">${cards}</div>
      <div class="india-card" style="margin-top:12px;">
        <div class="india-card-title">
          <span>Live Index Chart — ${state.overviewChartSym} (${state.overviewChartTf})</span>
          <div style="display:flex;gap:6px;align-items:center;">
            <select id="india-ov-sym" class="india-select" style="padding:3px 8px;font-size:11px;">
              ${['NIFTY50', 'BANKNIFTY', 'SENSEX', 'FINNIFTY', 'MIDCPNIFTY', 'INDIAVIX', 'NIFTYNEXT50', 'NIFTYIT', 'NIFTYAUTO', 'NIFTYPHARMA', 'NIFTYMETAL', 'NIFTYPSUBANK', 'BANKEX'].map(s => `<option value="${s}" ${state.overviewChartSym === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
            <select id="india-ov-tf" class="india-select" style="padding:3px 8px;font-size:11px;">
              ${['5m', '15m', '30m', '1h', '4h', '1d'].map(tf => `<option value="${tf}" ${state.overviewChartTf === tf ? 'selected' : ''}>${tf}</option>`).join('')}
            </select>
            <button type="button" class="chip-btn" data-india-of-jump="${state.overviewChartSym}" style="font-size:10px;">⚡ Open in Order Flow</button>
          </div>
        </div>
        <div id="india-overview-chart" style="height:290px;"></div>
      </div>
      <div class="india-grid" style="margin-top:12px;">
        <div class="india-card">
          <div class="india-card-title">Market Breadth (${b.universe})</div>
          <div class="india-metric"><span class="pos">${b.advances}</span> / <span class="neg">${b.declines}</span></div>
          <div style="height:8px;border-radius:4px;overflow:hidden;display:flex;margin:6px 0;background:rgba(148,163,184,0.18);">
            <div style="width:${advW}%;background:#10b981;"></div>
            <div style="width:${decW}%;background:#ef4444;"></div>
          </div>
          <div class="india-sub">Unchanged: ${b.unchanged} | A/D Ratio: ${b.adRatio ?? '—'}</div>
          <div class="india-sub">New 52W High/Low: ${b.new52WeekHighs} / ${b.new52WeekLows}</div>
          <div class="india-sub">Gap Up / Down: ${b.gapUps} / ${b.gapDowns}</div>
        </div>
        <div class="india-card">
          <div class="india-card-title">Trend & Volatility</div>
          <div class="india-metric ${data.marketTrend === 'BULLISH' ? 'pos' : data.marketTrend === 'BEARISH' ? 'neg' : 'neu'}">${data.marketTrend}</div>
          <div class="india-sub">VIX Regime: <strong>${data.volatilityCondition.regime}</strong></div>
          <div class="india-sub">${data.volatilityCondition.description}</div>
        </div>
        <div class="india-card">
          <div class="india-card-title">Active Data &amp; Broker Feeds</div>
          ${(data.activeFeeds || []).map(f => `<div class="india-sub"><strong>${f.name}:</strong> <span class="india-badge ${f.status === 'CONNECTED' ? 'pos' : ''}">${f.status}</span> <span style="opacity:0.75;">(${f.detail})</span></div>`).join('')}
          <div class="india-card-title" style="margin-top:10px;">Optional Broker APIs (.env)</div>
          ${data.brokerProviders.map(p => `<div class="india-sub">${p.name}: <span class="india-badge">${p.configured ? p.mode : 'UNCONFIGURED'}</span></div>`).join('')}
        </div>
      </div>
    `);

    if (chartRes?.candles?.length) {
      renderLightweightIndexChart('india-overview-chart', chartRes.candles, { height: 280 });
    }
    document.getElementById('india-ov-sym')?.addEventListener('change', e => {
      state.overviewChartSym = e.target.value;
      void loadOverview();
    });
    document.getElementById('india-ov-tf')?.addEventListener('change', e => {
      state.overviewChartTf = e.target.value;
      void loadOverview();
    });
    document.querySelectorAll('[data-india-chart-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.overviewChartSym = btn.dataset.indiaChartPick;
        void loadOverview();
      });
    });
    document.querySelectorAll('[data-india-of-jump]').forEach(btn => {
      btn.addEventListener('click', () => jumpToOrderFlow(btn.dataset.indiaOfJump));
    });
    document.querySelectorAll('[data-india-term-jump]').forEach(btn => {
      btn.addEventListener('click', () => jumpToTerminal(btn.dataset.indiaTermJump));
    });
  }

  async function loadContributionView(indexId) {
    const [data, chartRes] = await Promise.all([
      apiGet(`/api/india/contributions?index=${encodeURIComponent(indexId)}`),
      apiGet(`/api/india/technicals?symbol=${encodeURIComponent(indexId)}&timeframe=15m`).catch(() => null)
    ]);
    const maxAbs = Math.max(0.05, ...data.allContributors.map(c => Math.abs(c.contributionPercentPoints)));

    const renderBars = (list, title) => `
      <div class="india-card">
        <div class="india-card-title">${title}</div>
        ${list.map(c => {
          const w = Math.min(100, (Math.abs(c.contributionPercentPoints) / maxAbs) * 100);
          const color = c.contributionPercentPoints >= 0 ? '#10b981' : '#ef4444';
          return `
            <div class="india-bar-row">
              <strong>${c.symbol} (${c.weight}%)</strong>
              <div class="india-bar-track"><div class="india-bar-fill" style="width:${w}%;background:${color};"></div></div>
              <span class="${clsPct(c.contributionPercentPoints)}">${c.contributionPercentPoints >= 0 ? '+' : ''}${c.contributionPercentPoints.toFixed(3)}%pt</span>
            </div>
          `;
        }).join('')}
      </div>
    `;

    setContent(`
      <div class="india-toolbar">
        <select class="india-select" id="india-contrib-sel">
          ${['NIFTY50', 'SENSEX', 'BANKNIFTY', 'FINNIFTY'].map(i => `<option value="${i}" ${indexId === i ? 'selected' : ''}>${i}</option>`).join('')}
        </select>
        <button type="button" class="chip-btn" id="india-contrib-of">⚡ Order Flow (${indexId})</button>
        <button type="button" class="chip-btn" id="india-contrib-term">📈 Terminal Chart</button>
        <span class="india-badge">${data.driverClassification}</span>
        <span class="india-sub">${data.driverExplanation}</span>
      </div>
      <div class="india-grid">
        <div class="india-card"><div class="india-card-title">${data.indexName}</div><div class="india-metric">${fmt(data.indexValue)}</div><div class="india-sub ${clsPct(data.indexChangePercent)}">${fmtPct(data.indexChangePercent)}</div></div>
        <div class="india-card"><div class="india-card-title">Positive Contrib</div><div class="india-metric pos">+${data.positiveContributionPct.toFixed(3)}%pt</div></div>
        <div class="india-card"><div class="india-card-title">Negative Contrib</div><div class="india-metric neg">${data.negativeContributionPct.toFixed(3)}%pt</div></div>
        <div class="india-card"><div class="india-card-title">Net Computed</div><div class="india-metric ${clsPct(data.totalComputedContributionPct)}">${data.totalComputedContributionPct >= 0 ? '+' : ''}${data.totalComputedContributionPct.toFixed(3)}%pt</div></div>
      </div>
      <div class="india-grid" style="grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); margin-top:12px;">
        <div class="india-card">
          <div class="india-card-title">${data.indexName} Intraday Candlestick &amp; Volume</div>
          <div id="india-contrib-chart" style="height:240px;"></div>
        </div>
        <div class="india-card">
          <div class="india-card-title">Sector Contribution (%pt)</div>
          <canvas id="india-contrib-sector-canvas" style="width:100%;display:block;"></canvas>
        </div>
      </div>
      <div class="india-grid" style="grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); margin-top:12px;">
        ${renderBars(data.topPositive, 'Top 5 Positive Contributors')}
        ${renderBars(data.topNegative, 'Top 5 Negative Contributors')}
      </div>
      <div class="india-table-wrap" style="margin-top:12px;">
        <table class="india-table">
          <thead><tr><th>Sector</th><th>Weight %</th><th>Contribution (%pt)</th><th>Avg Move %</th><th>Stocks</th></tr></thead>
          <tbody>
            ${data.sectorBreakdown.map(s => `
              <tr>
                <td><strong>${s.sector}</strong></td>
                <td>${s.weight}%</td>
                <td class="${clsPct(s.contributionPct)}">${s.contributionPct >= 0 ? '+' : ''}${s.contributionPct.toFixed(3)}%pt</td>
                <td class="${clsPct(s.avgStockMovePct)}">${fmtPct(s.avgStockMovePct)}</td>
                <td>${s.stockCount}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `);

    if (chartRes?.candles?.length) {
      renderLightweightIndexChart('india-contrib-chart', chartRes.candles, { height: 230 });
    }
    drawSignedBarCanvas('india-contrib-sector-canvas', data.sectorBreakdown.slice(0, 10).map(s => ({ label: s.sector, value: s.contributionPct })), 230, '');

    document.getElementById('india-contrib-sel')?.addEventListener('change', e => {
      state.contribIndex = e.target.value;
      void loadContributionView(state.contribIndex);
    });
    document.getElementById('india-contrib-of')?.addEventListener('click', () => jumpToOrderFlow(indexId));
    document.getElementById('india-contrib-term')?.addEventListener('click', () => jumpToTerminal(indexId));
  }

  async function loadAllIndices(category = '') {
    const data = await apiGet(`/api/india/indices${category ? `?category=${category}` : ''}`);
    const validForChart = data.indices
      .filter(i => Number.isFinite(Number(i.changePercent)))
      .sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent))
      .slice(0, 14);
    const defaultSym = data.indices[0]?.id || 'NIFTY50';
    const chartRes = await apiGet(`/api/india/technicals?symbol=${encodeURIComponent(defaultSym)}&timeframe=15m`).catch(() => null);

    setContent(`
      <div class="india-toolbar">
        <span class="india-badge">Total Indices: ${data.totalCount}</span>
        <span class="india-badge">NSE Dynamic Sync: ${data.dynamicNseSynced ? 'LIVE' : 'CATALOG'}</span>
        <span class="india-sub">Click any index row to load its live chart or jump to Order Flow / Terminal.</span>
      </div>
      <div class="india-grid" style="grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); margin-bottom:12px;">
        <div class="india-card">
          <div class="india-card-title">Index Performance Ranking (% Change)</div>
          <canvas id="india-indices-rank-canvas" style="width:100%;display:block;"></canvas>
        </div>
        <div class="india-card">
          <div class="india-card-title">Selected Index Chart — <span id="india-allidx-chart-title">${defaultSym}</span></div>
          <div id="india-allidx-chart" style="height:220px;"></div>
        </div>
      </div>
      <div class="india-table-wrap">
        <table class="india-table">
          <thead><tr><th>Index</th><th>Exchange</th><th>Category</th><th>Value</th><th>Change %</th><th>Day High</th><th>Day Low</th><th>Actions</th></tr></thead>
          <tbody>
            ${data.indices.map(i => `
              <tr>
                <td><strong>${i.name}</strong></td>
                <td>${i.exchange}</td>
                <td><span class="india-badge">${i.category}</span></td>
                <td>${fmt(i.value)}</td>
                <td class="${clsPct(i.changePercent)}">${fmtPct(i.changePercent)}</td>
                <td>${fmt(i.dayHigh)}</td>
                <td>${fmt(i.dayLow)}</td>
                <td style="white-space:nowrap;">
                  <button type="button" class="chip-btn" data-idx-chart="${i.id}" style="font-size:10px;padding:2px 6px;">📈</button>
                  <button type="button" class="chip-btn" data-idx-of="${i.id}" style="font-size:10px;padding:2px 6px;">⚡ OF</button>
                  <button type="button" class="chip-btn" data-idx-term="${i.id}" style="font-size:10px;padding:2px 6px;">Term</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `);

    drawSignedBarCanvas('india-indices-rank-canvas', validForChart.map(i => ({ label: i.id.replace('NIFTY', 'N:'), value: i.changePercent })), 220, '%');
    if (chartRes?.candles?.length) {
      renderLightweightIndexChart('india-allidx-chart', chartRes.candles, { height: 215 });
    }
    document.querySelectorAll('[data-idx-chart]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const sym = btn.dataset.idxChart;
        const lbl = document.getElementById('india-allidx-chart-title');
        if (lbl) lbl.textContent = sym;
        const res = await apiGet(`/api/india/technicals?symbol=${encodeURIComponent(sym)}&timeframe=15m`).catch(() => null);
        if (res?.candles?.length) renderLightweightIndexChart('india-allidx-chart', res.candles, { height: 215 });
      });
    });
    document.querySelectorAll('[data-idx-of]').forEach(btn => btn.addEventListener('click', () => jumpToOrderFlow(btn.dataset.idxOf)));
    document.querySelectorAll('[data-idx-term]').forEach(btn => btn.addEventListener('click', () => jumpToTerminal(btn.dataset.idxTerm)));
  }

  async function loadStocksExplorer() {
    const data = await apiGet('/api/india/nifty50');
    const renderTable = () => {
      const q = state.stockFilter.toLowerCase();
      const rows = data.constituents
        .filter(c => !q || c.symbol.toLowerCase().includes(q) || c.name.toLowerCase().includes(q) || c.sector.toLowerCase().includes(q))
        .sort((a, b) => {
          const av = Number(a[state.sortKey] ?? -999999);
          const bv = Number(b[state.sortKey] ?? -999999);
          return (av - bv) * state.sortDir;
        });

      const tbody = document.getElementById('india-stocks-tbody');
      if (!tbody) return;
      tbody.innerHTML = rows.map(c => `
        <tr>
          <td><strong>${c.symbol}</strong><div class="india-sub">${c.sector}</div></td>
          <td>${fmt(c.price)}</td>
          <td class="${clsPct(c.changePercent)}">${fmtPct(c.changePercent)}</td>
          <td>${c.indexWeight}%</td>
          <td class="${clsPct(c.dailyContributionPct)}">${c.dailyContributionPct >= 0 ? '+' : ''}${c.dailyContributionPct.toFixed(3)}%pt</td>
          <td>${c.relativeVolume ?? '—'}x</td>
          <td>${fmt(c.technicals.vwap)}</td>
          <td>${c.technicals.rsi14 ?? '—'}</td>
          <td>${c.technicals.dailyTrend}</td>
          <td>${fmt(c.technicals.support)} / ${fmt(c.technicals.resistance)}</td>
        </tr>
      `).join('');
    };

    setContent(`
      <div class="india-toolbar">
        <input id="india-stock-search" class="india-input" placeholder="Search symbol, company, sector..." value="${state.stockFilter}" />
        <span class="india-badge">Weights NSE Synced: ${data.weightsSyncedFromNse ? 'YES' : 'BASELINE'}</span>
      </div>
      <div class="india-table-wrap">
        <table class="india-table">
          <thead>
            <tr>
              <th data-sort="symbol">Symbol</th>
              <th data-sort="price">Price</th>
              <th data-sort="changePercent">Chg %</th>
              <th data-sort="indexWeight">Weight %</th>
              <th data-sort="dailyContributionPct">Contrib %pt</th>
              <th data-sort="relativeVolume">RVOL</th>
              <th>VWAP</th>
              <th>RSI</th>
              <th>Daily Trend</th>
              <th>S / R</th>
            </tr>
          </thead>
          <tbody id="india-stocks-tbody"></tbody>
        </table>
      </div>
    `);
    renderTable();

    document.getElementById('india-stock-search')?.addEventListener('input', e => {
      state.stockFilter = e.target.value;
      renderTable();
    });
    document.querySelectorAll('[data-sort]').forEach(th => {
      th.addEventListener('click', () => {
        const k = th.dataset.sort;
        if (state.sortKey === k) state.sortDir *= -1;
        else { state.sortKey = k; state.sortDir = -1; }
        renderTable();
      });
    });
  }

  async function loadSectorRotation() {
    const data = await apiGet('/api/india/sectors');
    setContent(`
      <div class="india-grid">
        <div class="india-card"><div class="india-card-title">Strongest Today</div><div class="india-metric pos">${data.strongestToday?.sectorName || '—'}</div><div class="india-sub">${fmtPct(data.strongestToday?.dayChangePct)}</div></div>
        <div class="india-card"><div class="india-card-title">Weakest Today</div><div class="india-metric neg">${data.weakestToday?.sectorName || '—'}</div><div class="india-sub">${fmtPct(data.weakestToday?.dayChangePct)}</div></div>
        <div class="india-card"><div class="india-card-title">Strongest 1W</div><div class="india-metric pos">${data.strongestWeek?.sectorName || '—'}</div><div class="india-sub">${fmtPct(data.strongestWeek?.weekChangePct)}</div></div>
        <div class="india-card"><div class="india-card-title">Strongest 1M</div><div class="india-metric pos">${data.strongestMonth?.sectorName || '—'}</div><div class="india-sub">${fmtPct(data.strongestMonth?.monthChangePct)}</div></div>
      </div>
      <div class="india-grid" style="grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); margin-top:12px;">
        <div class="india-card">
          <div class="india-card-title">Sector Day Performance (%)</div>
          <canvas id="india-sector-day-canvas" style="width:100%;display:block;"></canvas>
        </div>
        <div class="india-card">
          <div class="india-card-title">1-Week Relative Strength vs NIFTY (%)</div>
          <canvas id="india-sector-rs-canvas" style="width:100%;display:block;"></canvas>
        </div>
      </div>
      ${data.rotationFlows.length ? `<div class="india-card" style="margin-top:12px;"><div class="india-card-title">Detected Capital Rotation</div>${data.rotationFlows.map(f => `<div class="india-sub">• <strong>${f.fromSector} → ${f.toSector}</strong>: ${f.rationale}</div>`).join('')}</div>` : ''}
      <div class="india-heatmap" style="margin-top:12px;">
        ${data.sectors.map(s => `
          <div class="india-heat-tile ${s.classification}">
            <div style="display:flex;justify-content:space-between;"><strong>${s.sectorName}</strong><span class="india-badge">${s.classification}</span></div>
            <div class="india-metric ${clsPct(s.dayChangePct)}" style="font-size:1.1rem;">${fmtPct(s.dayChangePct)}</div>
            <div class="india-sub">1W: ${fmtPct(s.weekChangePct)} | 1M: ${fmtPct(s.monthChangePct)}</div>
            <div class="india-sub">RS vs NIFTY (1W): ${fmtPct(s.rsVsNifty1w)}</div>
            <div class="india-sub">${s.breakoutState} · ${s.accumulationSignal}</div>
          </div>
        `).join('')}
      </div>
    `);
    drawSignedBarCanvas('india-sector-day-canvas', data.sectors.map(s => ({ label: s.sectorName, value: s.dayChangePct })), 220, '%');
    drawSignedBarCanvas('india-sector-rs-canvas', data.sectors.map(s => ({ label: s.sectorName, value: s.rsVsNifty1w ?? 0 })), 220, '%');
  }

  async function loadBanking() {
    const d = await apiGet('/api/india/banking');
    setContent(`
      <div class="india-grid">
        <div class="india-card"><div class="india-card-title">NIFTY BANK</div><div class="india-metric">${fmt(d.indices.bankNifty?.value)}</div><div class="india-sub ${clsPct(d.indices.bankNifty?.changePercent)}">${fmtPct(d.indices.bankNifty?.changePercent)}</div></div>
        <div class="india-card"><div class="india-card-title">Private vs PSU</div><div class="india-metric">${d.privateVsPsu.leader}</div><div class="india-sub">Pvt ${fmtPct(d.privateVsPsu.privateAvgChangePct)} vs PSU ${fmtPct(d.privateVsPsu.psuAvgChangePct)}</div></div>
        <div class="india-card"><div class="india-card-title">Banking Breadth</div><div class="india-metric"><span class="pos">${d.breadth.advances}</span> / <span class="neg">${d.breadth.declines}</span></div><div class="india-sub">A/D Ratio: ${d.breadth.adRatio ?? '—'}</div></div>
        <div class="india-card"><div class="india-card-title">NIFTY Correlation</div><div class="india-metric">${d.correlationWithNifty ?? '—'}</div><div class="india-sub">RS vs NIFTY: ${fmtPct(d.relativeStrengthVsNiftyPct)}</div></div>
      </div>
      <div class="india-card" style="margin-top:12px;">
        <div class="india-card-title">Bank Performance Comparison (% Change)</div>
        <canvas id="india-banking-canvas" style="width:100%;display:block;"></canvas>
      </div>
      <div class="india-table-wrap" style="margin-top:12px;">
        <table class="india-table">
          <thead><tr><th>Bank</th><th>Group</th><th>Price</th><th>Chg %</th><th>BN Weight</th><th>Contrib %pt</th><th>RVOL</th><th>RSI</th><th>Trend</th><th>Breakout</th></tr></thead>
          <tbody>
            ${d.banks.map(b => `
              <tr>
                <td><strong>${b.symbol}</strong></td>
                <td><span class="india-badge">${b.group}</span></td>
                <td>${fmt(b.price)}</td>
                <td class="${clsPct(b.changePercent)}">${fmtPct(b.changePercent)}</td>
                <td>${b.bankNiftyWeight}%</td>
                <td class="${clsPct(b.contributionPct)}">${b.contributionPct >= 0 ? '+' : ''}${b.contributionPct.toFixed(3)}%pt</td>
                <td>${b.relativeVolume ?? '—'}x</td>
                <td>${b.rsi14 ?? '—'}</td>
                <td>${b.trend}</td>
                <td>${b.breakoutState}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `);
    drawSignedBarCanvas('india-banking-canvas', d.banks.map(b => ({ label: b.symbol, value: b.changePercent })), 210, '%');
  }

  async function loadBreadth() {
    const b = await apiGet('/api/india/breadth');
    setContent(`
      <div class="india-grid">
        <div class="india-card"><div class="india-card-title">Advances / Declines</div><div class="india-metric"><span class="pos">${b.advances}</span> / <span class="neg">${b.declines}</span></div><div class="india-sub">${b.advancePct}% advancing (A/D ${b.advanceDeclineRatio ?? '—'})</div></div>
        <div class="india-card"><div class="india-card-title">% Above EMA 20 / 50 / 200</div><div class="india-metric">${b.pctAboveEma20 ?? '—'}% / ${b.pctAboveEma50 ?? '—'}% / ${b.pctAboveEma200 ?? '—'}%</div></div>
        <div class="india-card"><div class="india-card-title">52W Highs / Lows</div><div class="india-metric">${b.new52WeekHighs} / ${b.new52WeekLows}</div><div class="india-sub">Gap Up/Down: ${b.gapUpCount} / ${b.gapDownCount}</div></div>
        <div class="india-card"><div class="india-card-title">Divergence Status</div><div class="india-metric ${b.divergenceDetected ? 'neg' : 'pos'}">${b.divergenceType}</div><div class="india-sub">${b.divergenceExplanation}</div></div>
      </div>
      <div class="india-card" style="margin-top:12px;">
        <div class="india-card-title">Breadth Participation &amp; Moving Average Alignment (%)</div>
        <canvas id="india-breadth-canvas" style="width:100%;display:block;"></canvas>
      </div>
    `);
    drawSignedBarCanvas('india-breadth-canvas', [
      { label: 'Advancing%', value: b.advancePct || 0 },
      { label: '> EMA20', value: b.pctAboveEma20 || 0 },
      { label: '> EMA50', value: b.pctAboveEma50 || 0 },
      { label: '> EMA200', value: b.pctAboveEma200 || 0 }
    ], 210, '%');
  }

  async function loadInstitutional() {
    const d = await apiGet('/api/india/institutional');
    setContent(`
      <div class="india-grid">
        <div class="india-card">
          <div class="india-card-title">FII / FPI Cash <span class="india-badge">${d.fiiDiiCash.attribution.freshness}</span></div>
          <div class="india-metric ${clsPct(d.fiiDiiCash.fiiNetCr)}">${d.fiiDiiCash.available ? `₹${fmt(d.fiiDiiCash.fiiNetCr)} Cr` : 'UNAVAILABLE'}</div>
          <div class="india-sub">Buy: ₹${fmt(d.fiiDiiCash.fiiBuyCr)} Cr | Sell: ₹${fmt(d.fiiDiiCash.fiiSellCr)} Cr</div>
        </div>
        <div class="india-card">
          <div class="india-card-title">DII Cash <span class="india-badge">${d.fiiDiiCash.attribution.freshness}</span></div>
          <div class="india-metric ${clsPct(d.fiiDiiCash.diiNetCr)}">${d.fiiDiiCash.available ? `₹${fmt(d.fiiDiiCash.diiNetCr)} Cr` : 'UNAVAILABLE'}</div>
          <div class="india-sub">Buy: ₹${fmt(d.fiiDiiCash.diiBuyCr)} Cr | Sell: ₹${fmt(d.fiiDiiCash.diiSellCr)} Cr</div>
        </div>
      </div>
      ${d.fiiDiiCash.available ? `
        <div class="india-card" style="margin-top:12px;">
          <div class="india-card-title">FII vs DII Net &amp; Gross Cash Flows (₹ Cr)</div>
          <canvas id="india-fiidii-canvas" style="width:100%;display:block;"></canvas>
        </div>
      ` : ''}
      <div class="india-card" style="margin-top:12px;">
        <div class="india-card-title">Data Transparency & Missing Feed Notes</div>
        ${d.missingDataNotes.map(n => `<div class="india-sub">• ${n}</div>`).join('')}
      </div>
      ${d.largeDeals.length ? `
        <div class="india-table-wrap" style="margin-top:12px;">
          <table class="india-table">
            <thead><tr><th>Symbol</th><th>Type</th><th>Client</th><th>Side</th><th>Qty</th><th>Price</th><th>Date</th></tr></thead>
            <tbody>${d.largeDeals.map(x => `<tr><td><strong>${x.symbol}</strong></td><td>${x.dealType}</td><td>${x.clientName}</td><td>${x.side}</td><td>${x.quantity ?? '—'}</td><td>${fmt(x.price)}</td><td>${x.date}</td></tr>`).join('')}</tbody>
          </table>
        </div>
      ` : ''}
    `);
    if (d.fiiDiiCash.available) {
      drawSignedBarCanvas('india-fiidii-canvas', [
        { label: 'FII Buy', value: d.fiiDiiCash.fiiBuyCr || 0 },
        { label: 'FII Sell', value: -(d.fiiDiiCash.fiiSellCr || 0) },
        { label: 'FII Net', value: d.fiiDiiCash.fiiNetCr || 0 },
        { label: 'DII Buy', value: d.fiiDiiCash.diiBuyCr || 0 },
        { label: 'DII Sell', value: -(d.fiiDiiCash.diiSellCr || 0) },
        { label: 'DII Net', value: d.fiiDiiCash.diiNetCr || 0 }
      ], 210, '');
    }
  }

  async function loadOptions() {
    const d = await apiGet(`/api/india/derivatives?symbol=${encodeURIComponent(state.derivSymbol)}`);
    setContent(`
      <div class="india-toolbar">
        <select class="india-select" id="india-deriv-sym">
          ${['NIFTY', 'BANKNIFTY', 'FINNIFTY'].map(s => `<option value="${s}" ${state.derivSymbol === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
        <span class="india-sub">${d.disclaimer}</span>
      </div>
      ${!d.available ? `<div class="india-card"><div class="india-card-title">Option Chain Unavailable</div><div class="india-sub">${d.unavailableReason}</div></div>` : `
        <div class="india-grid">
          <div class="india-card"><div class="india-card-title">Spot / ATM</div><div class="india-metric">${fmt(d.spotPrice)}</div><div class="india-sub">ATM: ${d.atmStrike} | ATM IV: ${d.atmIv ?? '—'}%</div></div>
          <div class="india-card"><div class="india-card-title">PCR (OI / Vol)</div><div class="india-metric">${d.pcrOi ?? '—'}</div><div class="india-sub">Vol PCR: ${d.pcrVolume ?? '—'} | Max Pain: ${d.maxPainStrike ?? '—'}</div></div>
          <div class="india-card"><div class="india-card-title">Put Support Zones</div>${d.supportZones.map(z => `<div class="india-sub"><strong>${z.strike}</strong>: ${z.putOi.toLocaleString()} OI</div>`).join('')}</div>
          <div class="india-card"><div class="india-card-title">Call Resistance Zones</div>${d.resistanceZones.map(z => `<div class="india-sub"><strong>${z.strike}</strong>: ${z.callOi.toLocaleString()} OI</div>`).join('')}</div>
        </div>
        <div class="india-card" style="margin-top:12px;">
          <div class="india-card-title">Strike-by-Strike Call OI vs Put OI Profile (Spot ${fmt(d.spotPrice)} · Max Pain ${d.maxPainStrike ?? '—'})</div>
          <canvas id="india-options-oi-canvas" style="width:100%;display:block;"></canvas>
        </div>
        <div class="india-table-wrap" style="margin-top:12px;">
          <table class="india-table">
            <thead><tr><th>CE OI</th><th>CE ChgOI</th><th>CE IV</th><th>CE Δ</th><th>CE LTP</th><th>Strike</th><th>PE LTP</th><th>PE Δ</th><th>PE IV</th><th>PE ChgOI</th><th>PE OI</th></tr></thead>
            <tbody>
              ${d.strikes.map(s => `
                <tr style="${s.moneyness === 'ATM' ? 'background:rgba(239,68,68,0.12);' : ''}">
                  <td>${s.callOi?.toLocaleString() ?? '—'}</td>
                  <td class="${clsPct(s.callChangeInOi)}">${s.callChangeInOi?.toLocaleString() ?? '—'}</td>
                  <td>${s.callIv ?? '—'}</td>
                  <td>${s.callDelta ?? '—'}</td>
                  <td>${fmt(s.callLtp)}</td>
                  <td><strong>${s.strike}</strong></td>
                  <td>${fmt(s.putLtp)}</td>
                  <td>${s.putDelta ?? '—'}</td>
                  <td>${s.putIv ?? '—'}</td>
                  <td class="${clsPct(s.putChangeInOi)}">${s.putChangeInOi?.toLocaleString() ?? '—'}</td>
                  <td>${s.putOi?.toLocaleString() ?? '—'}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    `);

    if (d.available && d.strikes?.length) {
      const setup = setupChartCanvas('india-options-oi-canvas', 220);
      if (setup) {
        const { ctx, w, h } = setup;
        const rows = d.strikes;
        const maxOi = Math.max(1, ...rows.flatMap(r => [r.callOi || 0, r.putOi || 0]));
        const pad = { l: 48, r: 12, t: 16, b: 28 };
        const pw = w - pad.l - pad.r;
        const ph = h - pad.t - pad.b;
        const grpW = pw / rows.length;
        const bw = Math.max(3, grpW * 0.36);

        rows.forEach((r, idx) => {
          const gx = pad.l + idx * grpW;
          const ceH = ((r.callOi || 0) / maxOi) * ph;
          const peH = ((r.putOi || 0) / maxOi) * ph;
          ctx.fillStyle = 'rgba(244, 63, 94, 0.8)';
          ctx.fillRect(gx + 2, pad.t + ph - ceH, bw, ceH);
          ctx.fillStyle = 'rgba(16, 185, 129, 0.8)';
          ctx.fillRect(gx + 4 + bw, pad.t + ph - peH, bw, peH);
          if (idx % Math.max(1, Math.floor(rows.length / 8)) === 0 || r.moneyness === 'ATM') {
            ctx.fillStyle = r.moneyness === 'ATM' ? '#fbbf24' : '#94a3b8';
            ctx.font = '9px "JetBrains Mono", monospace';
            ctx.textAlign = 'center';
            ctx.fillText(String(r.strike), gx + grpW / 2, h - 10);
          }
        });
        ctx.font = '9px "JetBrains Mono", monospace';
        ctx.fillStyle = '#f43f5e';
        ctx.textAlign = 'left';
        ctx.fillText('■ Call OI (Resistance)', pad.l + 4, pad.t + 10);
        ctx.fillStyle = '#10b981';
        ctx.fillText('■ Put OI (Support)', pad.l + 140, pad.t + 10);
      }
    }

    document.getElementById('india-deriv-sym')?.addEventListener('change', e => {
      state.derivSymbol = e.target.value;
      void loadOptions();
    });
  }

  async function loadGlobal() {
    const d = await apiGet('/api/india/global');
    setContent(`
      <div class="india-card" style="margin-bottom:12px;">
        <div class="india-card-title">Global Sentiment & Overnight Risk <span class="india-badge">${d.overnightRiskLevel}</span></div>
        <div class="india-sub">${d.summary}</div>
      </div>
      <div class="india-table-wrap">
        <table class="india-table">
          <thead><tr><th>Market</th><th>Region</th><th>Price</th><th>Change %</th><th>Corr vs NIFTY</th><th>Corr vs SENSEX</th></tr></thead>
          <tbody>
            ${d.items.map(i => `
              <tr>
                <td><strong>${i.name}</strong></td>
                <td><span class="india-badge">${i.region}</span></td>
                <td>${fmt(i.price)}</td>
                <td class="${clsPct(i.changePercent)}">${fmtPct(i.changePercent)}</td>
                <td>${i.correlationWithNifty ?? '—'}</td>
                <td>${i.correlationWithSensex ?? '—'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `);
  }

  async function loadEconomicOrNews(mode) {
    const d = await apiGet('/api/india/economic');
    if (mode === 'calendar') {
      setContent(`
        <div class="india-table-wrap">
          <table class="india-table">
            <thead><tr><th>Economic Event</th><th>Category</th><th>Importance</th><th>Schedule</th><th>Source</th></tr></thead>
            <tbody>
              ${d.upcomingAndRecentEvents.map(e => `
                <tr><td><strong>${e.event}</strong></td><td>${e.category}</td><td><span class="india-badge">${e.importance}</span></td><td>${e.scheduleNote}</td><td>${e.source}</td></tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `);
    } else {
      setContent(`
        <div class="india-table-wrap">
          <table class="india-table">
            <thead><tr><th>Headline</th><th>Category</th><th>Verification</th><th>Impact</th><th>Sentiment</th><th>Timestamp</th></tr></thead>
            <tbody>
              ${d.newsItems.map(n => `
                <tr>
                  <td><a href="${n.url}" target="_blank" rel="noopener" style="color:#93c5fd;">${n.title}</a><div class="india-sub">${n.source}</div></td>
                  <td><span class="india-badge">${n.category}</span></td>
                  <td><span class="india-badge">${n.verificationStatus}</span></td>
                  <td>${n.impactLevel}</td>
                  <td class="${n.sentiment === 'BULLISH' ? 'pos' : n.sentiment === 'BEARISH' ? 'neg' : 'neu'}">${n.sentiment}</td>
                  <td>${new Date(n.publishedAt).toLocaleString()}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `);
    }
  }

  async function loadTechnicals() {
    const d = await apiGet(`/api/india/technicals?symbol=${encodeURIComponent(state.techSymbol)}&timeframe=${encodeURIComponent(state.techTimeframe)}`);
    setContent(`
      <div class="india-toolbar">
        <select id="india-tech-preset" class="india-select">
          <option value="">Quick Index...</option>
          ${['NIFTY50', 'BANKNIFTY', 'SENSEX', 'FINNIFTY', 'MIDCPNIFTY', 'INDIAVIX', 'NIFTYNEXT50', 'NIFTYIT', 'NIFTYAUTO', 'NIFTYPHARMA', 'NIFTYMETAL', 'NIFTYPSUBANK', 'NIFTYREALTY', 'NIFTYENERGY', 'NIFTYDEFENCE', 'BANKEX'].map(s => `<option value="${s}" ${state.techSymbol === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
        <input id="india-tech-sym" class="india-input" value="${state.techSymbol}" placeholder="NIFTY50, BANKNIFTY, HDFCBANK.NS..." />
        <select id="india-tech-tf" class="india-select">
          ${['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d', '1wk', '1mo'].map(tf => `<option value="${tf}" ${state.techTimeframe === tf ? 'selected' : ''}>${tf}</option>`).join('')}
        </select>
        <button id="india-tech-go" class="btn btn-primary btn-sm">Analyze</button>
        <button id="india-tech-of" class="chip-btn">⚡ Order Flow (${state.techSymbol})</button>
        <button id="india-tech-term" class="chip-btn">📈 Terminal</button>
      </div>
      <div class="india-grid">
        <div class="india-card"><div class="india-card-title">${d.symbol} (${d.timeframe})</div><div class="india-metric">${fmt(d.lastPrice)}</div><div class="india-sub">Alignment: <strong>${d.trend.alignment}</strong></div><div class="india-sub">VWAP: ${fmt(d.trend.vwap)}</div></div>
        <div class="india-card"><div class="india-card-title">EMAs (9 / 20 / 50 / 200)</div><div class="india-sub">EMA 9: ${fmt(d.trend.ema9)} | EMA 20: ${fmt(d.trend.ema20)}</div><div class="india-sub">EMA 50: ${fmt(d.trend.ema50)} | EMA 200: ${fmt(d.trend.ema200)}</div></div>
        <div class="india-card"><div class="india-card-title">Momentum</div><div class="india-sub">RSI(14): ${d.momentum.rsi14 ?? '—'} | ADX: ${d.momentum.adx14 ?? '—'}</div><div class="india-sub">Stoch: ${d.momentum.stochK ?? '—'}/${d.momentum.stochD ?? '—'} | ROC: ${d.momentum.roc12 ?? '—'}%</div></div>
        <div class="india-card"><div class="india-card-title">Price Action & VP</div><div class="india-sub">Structure: <strong>${d.priceAction.marketStructure}</strong> (${d.priceAction.lastEvent})</div><div class="india-sub">POC: ${fmt(d.volume.poc)} | Sweep: ${d.priceAction.liquiditySweep}</div></div>
      </div>
      <div id="india-tech-chart" class="india-card" style="height:360px;margin-top:12px;"></div>
    `);

    if (d.candles?.length) {
      const computeEma = (arr, period) => {
        const k = 2 / (period + 1);
        let ema = arr[0].close;
        const out = [];
        let lastT = -1;
        for (const c of arr) {
          ema = c.close * k + ema * (1 - k);
          const t = Math.floor(c.timestamp / 1000);
          if (t <= lastT) continue;
          lastT = t;
          out.push({ time: t, value: Number(ema.toFixed(2)) });
        }
        return out;
      };
      renderLightweightIndexChart('india-tech-chart', d.candles, {
        height: 330,
        overlays: [
          { title: 'EMA 9', color: '#38bdf8', data: computeEma(d.candles, 9) },
          { title: 'EMA 20', color: '#f59e0b', data: computeEma(d.candles, 20) }
        ]
      });
    }

    document.getElementById('india-tech-preset')?.addEventListener('change', e => {
      if (e.target.value) {
        state.techSymbol = e.target.value;
        void loadTechnicals();
      }
    });
    document.getElementById('india-tech-go')?.addEventListener('click', () => {
      state.techSymbol = document.getElementById('india-tech-sym').value.trim().toUpperCase() || 'NIFTY50';
      state.techTimeframe = document.getElementById('india-tech-tf').value;
      void loadTechnicals();
    });
    document.getElementById('india-tech-of')?.addEventListener('click', () => jumpToOrderFlow(state.techSymbol));
    document.getElementById('india-tech-term')?.addEventListener('click', () => jumpToTerminal(state.techSymbol));
  }

  async function loadRegime() {
    const r = await apiGet('/api/india/regime');
    setContent(`
      <div class="india-grid">
        <div class="india-card"><div class="india-card-title">Primary Market Regime</div><div class="india-metric">${r.primaryRegime}</div><div class="india-sub">Confidence: ${r.confidence}%</div></div>
        <div class="india-card"><div class="india-card-title">NIFTY / BANK NIFTY</div><div class="india-sub">NIFTY: ${r.niftyTrend}</div><div class="india-sub">BANK NIFTY: ${r.bankNiftyTrend}</div></div>
        <div class="india-card"><div class="india-card-title">VIX & Breadth</div><div class="india-metric">${fmt(r.indiaVix)}</div><div class="india-sub">Advancing: ${r.breadthAdvancePct ?? '—'}% | Leader: ${r.leadingSector || '—'}</div></div>
      </div>
      <div class="india-card" style="margin-top:12px;">
        <div class="india-card-title">Regime Explanation</div>
        ${r.reasons.map(x => `<div class="india-sub">• ${x}</div>`).join('')}
      </div>
    `);
  }

  async function loadAiAgent(initialQuestion) {
    setContent(`
      <div class="india-toolbar">
        <input id="india-ai-q" class="india-input" style="flex:1;min-width:260px;" value="${initialQuestion || 'Why is NIFTY rising or falling today?'}" />
        <button id="india-ai-ask" class="btn btn-primary btn-sm">Ask AI Intelligence</button>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;">
        ${[
          'Why is NIFTY moving today?',
          'Which stocks are contributing most?',
          'Is BANK NIFTY stronger than NIFTY?',
          'Which sectors are attracting capital?',
          'What is the overall market regime?'
        ].map(p => `<button class="india-tab-btn" data-ai-preset="${p}">${p}</button>`).join('')}
      </div>
      <div id="india-ai-answer" class="india-card"><div class="india-sub">Click "Ask AI Intelligence" to run verified multi-module reasoning...</div></div>
    `);

    const runQuery = async q => {
      const box = document.getElementById('india-ai-answer');
      if (box) box.innerHTML = '<div class="india-sub">Retrieving live NSE/BSE, breadth, contribution, and macro data...</div>';
      const ans = await apiPost('/api/india/ai/ask', { question: q });
      if (!box) return;
      box.innerHTML = `
        <div class="india-card-title">Observation <span class="india-badge">Confidence: ${ans.confidenceLevel}%</span></div>
        <div style="color:#f8fafc;font-size:0.9rem;margin-bottom:10px;">${ans.observation}</div>
        <div class="india-card-title">Reasoning</div>
        ${ans.reasoning.map(r => `<div class="india-sub">• ${r}</div>`).join('')}
        <div class="india-card-title" style="margin-top:10px;">Supporting Data</div>
        ${ans.supportingData.map(s => `<div class="india-sub"><strong>${s.label}:</strong> ${s.value} <span class="india-badge">${s.source}</span></div>`).join('')}
        <div class="india-card-title" style="margin-top:10px;">Invalidation Criteria</div>
        <div class="india-sub">${ans.invalidationCriteria}</div>
        ${ans.missingInformation.length ? `<div class="india-card-title" style="margin-top:10px;">Missing Information / Uncertainty</div>${ans.missingInformation.map(m => `<div class="india-sub neg">• ${m}</div>`).join('')}` : ''}
      `;
    };

    document.getElementById('india-ai-ask')?.addEventListener('click', () => {
      const q = document.getElementById('india-ai-q').value;
      void runQuery(q);
    });
    document.querySelectorAll('[data-ai-preset]').forEach(b => {
      b.addEventListener('click', () => {
        const q = b.dataset.aiPreset;
        document.getElementById('india-ai-q').value = q;
        void runQuery(q);
      });
    });
  }

  async function loadAgentComm() {
    const [ctx, alertsRes, watchRes] = await Promise.all([
      apiGet('/api/india/agent-context'),
      apiGet('/api/india/alerts'),
      apiGet('/api/india/watchlist')
    ]);
    setContent(`
      <div class="india-grid">
        <div class="india-card">
          <div class="india-card-title">Trading Agent Context Feed</div>
          <div class="india-sub">NIFTY Trend: <strong>${ctx.niftyTrend}</strong> | BN Confirm: <strong>${ctx.bankNiftyConfirmation}</strong></div>
          <div class="india-sub">Regime: <strong>${ctx.regime}</strong> (${ctx.regimeConfidence}%)</div>
          <div class="india-sub">Banking: ${ctx.bankingStrength} | IT: ${ctx.itStrength}</div>
          <div class="india-sub">Breadth: ${ctx.breadth.advancePct}% | VIX: ${ctx.indiaVix ?? '—'}</div>
          <div class="india-sub">Data Confidence: ${ctx.dataConfidence}% | Stale Blocked: ${ctx.staleDataBlocked}</div>
        </div>
        <div class="india-card">
          <div class="india-card-title">Autonomous Alerts <button id="india-scan-alerts" class="chip-btn">Run Scan</button></div>
          ${alertsRes.alerts.slice(0, 6).map(a => `<div class="india-sub"><strong>[${a.severity}] ${a.title}</strong> — ${a.whyItMatters}</div>`).join('') || '<div class="india-sub">No alerts recorded yet.</div>'}
        </div>
        <div class="india-card">
          <div class="india-card-title">Custom Watchlist</div>
          <div class="india-sub">${watchRes.symbols.join(', ')}</div>
        </div>
      </div>
    `);
    document.getElementById('india-scan-alerts')?.addEventListener('click', async () => {
      await apiPost('/api/india/alerts/scan', {});
      void loadAgentComm();
    });
  }

  async function loadNiftyConstituentsIntelligence() {
    const [snap, historyData] = await Promise.all([
      apiGet('/api/india/nifty-intelligence'),
      apiGet('/api/india/nifty-intelligence/history?limit=30').catch(() => ({ snapshots: [] }))
    ]);

    const snapshots = Array.isArray(historyData?.snapshots) ? historyData.snapshots : [];
    const activeSnap =
      state.niftyReplayIdx >= 0 && snapshots[state.niftyReplayIdx] ? snapshots[state.niftyReplayIdx] : snap;

    const b = activeSnap.breadth || {};
    const c = activeSnap.contribution || {};
    const divs = Array.isArray(activeSnap.divergences) ? activeSnap.divergences : [];
    const sectors = Array.isArray(activeSnap.sectorLeaders) ? activeSnap.sectorLeaders : [];
    const inst = activeSnap.institutionalContext || {};

    const score = Number(b.breadthStrengthScore ?? 50);
    const gaugeColor =
      score >= 70 ? '#10b981' : score >= 55 ? '#34d399' : score >= 42 ? '#fbbf24' : '#f43f5e';
    const freshnessBadge = activeSnap.is_stale
      ? '<span class="india-badge" style="background:rgba(244,63,94,0.2);color:#fda4af">STALE / BLOCKED</span>'
      : `<span class="india-badge" style="background:rgba(16,185,129,0.2);color:#6ee7b7">LIVE · ${b.source_type || 'VERIFIED'}</span>`;

    const allContribs = Array.isArray(c.allContributors) ? c.allContributors : [];
    const uniqueSectors = ['ALL', ...Array.from(new Set(allContribs.map(x => x.sector).filter(Boolean))).sort()];
    const filteredHeat =
      state.niftySectorFilter === 'ALL'
        ? allContribs
        : allContribs.filter(x => x.sector === state.niftySectorFilter);

    const heatHtml = filteredHeat
      .map(item => {
        const chg = Number(item.change_percent || 0);
        const alpha = Math.min(0.42, 0.08 + Math.abs(chg) * 0.09);
        const bg =
          chg > 0.05
            ? `rgba(16,185,129,${alpha.toFixed(2)})`
            : chg < -0.05
              ? `rgba(244,63,94,${alpha.toFixed(2)})`
              : 'rgba(51,65,85,0.35)';
        const pts = Number(item.estimated_index_points || 0);
        return `
          <div class="nifty-heat-cell" style="background:${bg}" data-sym="${item.symbol}.NS">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <strong style="font-size:0.8rem">${item.symbol}</strong>
              <span class="india-badge">${Number(item.index_weight || 0).toFixed(1)}%</span>
            </div>
            <div class="${chg >= 0 ? 'pos' : 'neg'}" style="font-weight:700;font-size:0.86rem">
              ${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%
            </div>
            <div class="india-sub" style="font-size:0.7rem">
              ${pts >= 0 ? '+' : ''}${pts.toFixed(2)} pts · RVOL ${item.volume_expansion != null ? item.volume_expansion + 'x' : 'N/A'}
            </div>
          </div>`;
      })
      .join('');

    const topPosRows = (c.top5Positive || [])
      .map(
        x => `<tr>
          <td><strong>${x.symbol}</strong></td>
          <td>${x.index_weight}%</td>
          <td class="pos">+${x.change_percent}%</td>
          <td class="pos">+${x.estimated_index_points} pts</td>
          <td>${x.share_of_move_pct}%</td>
        </tr>`
      )
      .join('');

    const topNegRows = (c.top5Negative || [])
      .map(
        x => `<tr>
          <td><strong>${x.symbol}</strong></td>
          <td>${x.index_weight}%</td>
          <td class="neg">${x.change_percent}%</td>
          <td class="neg">${x.estimated_index_points} pts</td>
          <td>${x.share_of_move_pct}%</td>
        </tr>`
      )
      .join('');

    const sectorRows = sectors
      .map(
        s => `<tr>
          <td><strong>${s.sector}</strong></td>
          <td class="${(s.changePct ?? 0) >= 0 ? 'pos' : 'neg'}">${s.changePct != null ? (s.changePct >= 0 ? '+' : '') + s.changePct + '%' : 'N/A'}</td>
          <td class="${(s.rsVsNifty ?? 0) >= 0 ? 'pos' : 'neg'}">${s.rsVsNifty != null ? (s.rsVsNifty >= 0 ? '+' : '') + s.rsVsNifty + '%' : 'N/A'}</td>
          <td>${s.momentumScore}</td>
        </tr>`
      )
      .join('');

    const divHtml =
      divs.length === 0
        ? '<div class="india-sub">No active index-vs-constituent divergences (A–H) detected.</div>'
        : divs
            .map(
              d => `<div class="nifty-div-card ${d.severity}">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
                  <strong>[${d.type}] ${d.name}</strong>
                  <span class="india-badge">${d.severity} · ${d.direction} · ${d.confidence}%</span>
                </div>
                <div class="india-sub">${(d.evidence || []).join(' | ')}</div>
              </div>`
            )
            .join('');

    const replayOpts = [
      '<option value="-1">Live Snapshot (Current)</option>',
      ...snapshots.map(
        (s, idx) =>
          `<option value="${idx}" ${state.niftyReplayIdx === idx ? 'selected' : ''}>${new Date(s.timestamp).toLocaleString('en-IN', { hour12: false })} — Score ${s.breadth?.breadthStrengthScore ?? 'N/A'}</option>`
      )
    ].join('');

    setContent(`
      <!-- A. Market Overview Bar -->
      <div class="india-card">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px">
          <div>
            <div class="india-card-title" style="margin-bottom:4px">NIFTY 50 Constituents Intelligence ${freshnessBadge}</div>
            <div style="display:flex;gap:16px;align-items:baseline;flex-wrap:wrap">
              <span style="font-size:1.35rem;font-weight:700">${activeSnap.niftyLevel != null ? activeSnap.niftyLevel.toLocaleString('en-IN') : 'N/A'}</span>
              <span class="${(activeSnap.niftyChangePct ?? 0) >= 0 ? 'pos' : 'neg'}" style="font-weight:700">
                ${activeSnap.niftyChangePct != null ? (activeSnap.niftyChangePct >= 0 ? '+' : '') + activeSnap.niftyChangePct + '%' : 'N/A'}
              </span>
              <span class="india-sub">A/D: <strong class="pos">${b.advances ?? 0}</strong> / <strong class="neg">${b.declines ?? 0}</strong> (Ratio ${b.adRatio ?? 'N/A'})</span>
              <span class="india-badge">${b.breadthRegime || 'Neutral/Mixed Breadth'}</span>
            </div>
          </div>
          <div style="min-width:220px">
            <div style="display:flex;justify-content:space-between;font-size:0.75rem;margin-bottom:4px">
              <span>Breadth Strength Score</span>
              <strong>${score} / 100</strong>
            </div>
            <div class="nifty-gauge-bar"><div class="nifty-gauge-fill" style="width:${score}%;background:${gaugeColor}"></div></div>
            <div class="india-sub" style="margin-top:4px;font-size:0.7rem">
              &gt;VWAP: ${b.pctAboveVwap ?? 'N/A'}% · &gt;EMA20: ${b.pctAboveEma20 ?? 'N/A'}% · &gt;EMA50: ${b.pctAboveEma50 ?? 'N/A'}% · VIX: ${activeSnap.indiaVix ?? 'N/A'}
            </div>
          </div>
        </div>
      </div>

      <!-- C. Index Contribution Ranking + Concentration Banner -->
      ${
        c.heavyweightConcentrationRisk?.detected
          ? `<div class="nifty-warn-banner">⚠ ${c.heavyweightConcentrationRisk.explanation}</div>`
          : ''
      }
      <div class="india-grid-2">
        <div class="india-card">
          <div class="india-card-title">Top 5 Positive Contributors (${c.positivePoints >= 0 ? '+' : ''}${c.positivePoints ?? 0} pts)</div>
          <table class="india-table">
            <thead><tr><th>Symbol</th><th>Wt</th><th>Chg%</th><th>Impact</th><th>Share</th></tr></thead>
            <tbody>${topPosRows || '<tr><td colspan="5" class="india-sub">None</td></tr>'}</tbody>
          </table>
        </div>
        <div class="india-card">
          <div class="india-card-title">Top 5 Negative Drags (${c.negativePoints ?? 0} pts)</div>
          <table class="india-table">
            <thead><tr><th>Symbol</th><th>Wt</th><th>Chg%</th><th>Impact</th><th>Share</th></tr></thead>
            <tbody>${topNegRows || '<tr><td colspan="5" class="india-sub">None</td></tr>'}</tbody>
          </table>
        </div>
      </div>

      <!-- B. 50-Stock Constituents Heatmap -->
      <div class="india-card">
        <div class="india-toolbar" style="justify-content:space-between">
          <div class="india-card-title" style="margin:0">50-Stock Constituents Heatmap (${filteredHeat.length})</div>
          <select id="nifty-sector-filter" class="india-select">
            ${uniqueSectors.map(s => `<option value="${s}" ${state.niftySectorFilter === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>
        <div class="nifty-heatmap-grid">${heatHtml || '<div class="india-sub">No constituent data</div>'}</div>
      </div>

      <!-- D. Sector Rotation Matrix & E. Divergence Monitor -->
      <div class="india-grid-2">
        <div class="india-card">
          <div class="india-card-title">Sector Rotation Matrix</div>
          <table class="india-table">
            <thead><tr><th>Sector</th><th>1D%</th><th>RS vs NIFTY</th><th>Mom</th></tr></thead>
            <tbody>${sectorRows || '<tr><td colspan="4" class="india-sub">Unavailable</td></tr>'}</tbody>
          </table>
        </div>
        <div class="india-card">
          <div class="india-card-title">Divergence Monitor (Rules A–H)</div>
          ${divHtml}
        </div>
      </div>

      <!-- F. AI Intelligence Feed & G. Historical Replay View -->
      <div class="india-grid-2">
        <div class="india-card">
          <div class="india-card-title">AI Intelligence Feed & Institutional Context</div>
          <p style="font-size:0.84rem;line-height:1.5;margin:0 0 10px 0">${activeSnap.narrativeSummary || ''}</p>
          <div style="display:flex;flex-wrap:wrap;gap:6px">
            <span class="india-badge">FII Net: ${inst.fiiNetCr?.value != null ? '₹' + inst.fiiNetCr.value + ' Cr' : 'N/A'} (${inst.fiiNetCr?.source_type || 'N/A'})</span>
            <span class="india-badge">DII Net: ${inst.diiNetCr?.value != null ? '₹' + inst.diiNetCr.value + ' Cr' : 'N/A'}</span>
            <span class="india-badge">PCR OI: ${inst.pcrOi?.value ?? 'N/A'} (${inst.pcrOi?.source_type || 'N/A'})</span>
            <span class="india-badge">Futures: ${inst.futuresBuildup?.value || 'UNAVAILABLE'}</span>
          </div>
        </div>
        <div class="india-card">
          <div class="india-card-title">Historical Replay View (${snapshots.length} Persisted Snapshots)</div>
          <div class="india-toolbar">
            <select id="nifty-replay-select" class="india-select" style="flex:1">${replayOpts}</select>
          </div>
          <div class="india-sub">Select a persisted snapshot timestamp to inspect historical breadth, concentration, and divergences without look-ahead bias.</div>
        </div>
      </div>
    `);

    document.getElementById('nifty-sector-filter')?.addEventListener('change', e => {
      state.niftySectorFilter = e.target.value;
      void loadNiftyConstituentsIntelligence();
    });
    document.getElementById('nifty-replay-select')?.addEventListener('change', e => {
      state.niftyReplayIdx = Number(e.target.value);
      void loadNiftyConstituentsIntelligence();
    });
    document.querySelectorAll('.nifty-heat-cell[data-sym]').forEach(el => {
      el.addEventListener('click', () => jumpToTerminal(el.getAttribute('data-sym')));
    });
  }

  async function loadActiveTab(silent = false) {
    if (state.isFetching && silent) return;
    state.isFetching = true;
    try {
      if (!silent) {
        setContent('<div class="india-card"><div class="india-sub">Loading Indian Market Intelligence...</div></div>');
      }
      // Do not wipe AI Agent Q&A, focused search input, or interactive charts on silent background refresh
      if (silent && state.activeTab === 'ai_agent') return;
      if (silent && state.activeTab === 'stocks' && document.activeElement?.id === 'india-stock-search') return;
      if (silent && ['technicals', 'all_indices', 'sector_indices', 'nifty50', 'sensex', 'banknifty', 'contributions'].includes(state.activeTab)) {
        const tickEl = document.getElementById('india-last-tick');
        if (tickEl) tickEl.textContent = `Last tick: ${new Date().toLocaleTimeString('en-IN', { hour12: false })} IST`;
        return;
      }

      switch (state.activeTab) {
        case 'overview': await loadOverview(); break;
        case 'nifty_intel': await loadNiftyConstituentsIntelligence(); break;
        case 'nifty50': await loadContributionView('NIFTY50'); break;
        case 'sensex': await loadContributionView('SENSEX'); break;
        case 'banknifty': await loadContributionView('BANKNIFTY'); break;
        case 'sector_indices': await loadAllIndices('SECTORAL'); break;
        case 'all_indices': await loadAllIndices(''); break;
        case 'stocks': await loadStocksExplorer(); break;
        case 'breadth': await loadBreadth(); break;
        case 'contributions': await loadContributionView(state.contribIndex); break;
        case 'rotation': await loadSectorRotation(); break;
        case 'banking': await loadBanking(); break;
        case 'institutional': await loadInstitutional(); break;
        case 'options': await loadOptions(); break;
        case 'global': await loadGlobal(); break;
        case 'calendar': await loadEconomicOrNews('calendar'); break;
        case 'news': await loadEconomicOrNews('news'); break;
        case 'technicals': await loadTechnicals(); break;
        case 'regime': await loadRegime(); break;
        case 'ai_agent': await loadAiAgent(); break;
        case 'agent_comm': await loadAgentComm(); break;
      }
      const tickEl = document.getElementById('india-last-tick');
      if (tickEl) {
        tickEl.textContent = `Last tick: ${new Date().toLocaleTimeString('en-IN', { hour12: false })} IST`;
      }
    } catch (err) {
      if (!silent) {
        setContent(`<div class="india-card"><div class="india-card-title">Error</div><div class="india-sub neg">${err.message}</div></div>`);
      }
    } finally {
      state.isFetching = false;
    }
  }

  function updateLiveButton() {
    const btn = document.getElementById('india-live-toggle');
    if (!btn) return;
    if (state.liveEnabled) {
      btn.textContent = '● LIVE 2.5s';
      btn.style.background = 'rgba(16,185,129,0.18)';
      btn.style.color = '#34d399';
      btn.style.borderColor = 'rgba(52,211,153,0.4)';
    } else {
      btn.textContent = '○ PAUSED';
      btn.style.background = 'rgba(100,116,139,0.18)';
      btn.style.color = '#94a3b8';
      btn.style.borderColor = 'rgba(148,163,184,0.3)';
    }
  }

  function ensureLiveLoop() {
    if (state.liveTimer) return;
    state.liveTimer = setInterval(() => {
      const ws = document.getElementById('ws-markets');
      const sub = document.getElementById('sub-india');
      const pane = document.getElementById('view-india');
      const isVisible = Boolean(
        (ws && ws.classList.contains('active') && sub && sub.classList.contains('active')) ||
        (pane && pane.classList.contains('active'))
      );
      if (state.liveEnabled && isVisible && document.visibilityState !== 'hidden') {
        void loadActiveTab(true);
      }
    }, 8000);
  }

  window.IndiaIntel = {
    init() {
      if (!state.initialized) {
        state.initialized = true;
        renderSubnav();
        updateLiveButton();
        document.getElementById('india-refresh-btn')?.addEventListener('click', () => void loadActiveTab(false));
        document.getElementById('india-live-toggle')?.addEventListener('click', () => {
          state.liveEnabled = !state.liveEnabled;
          updateLiveButton();
          if (state.liveEnabled) void loadActiveTab(true);
        });
        ensureLiveLoop();
      }
      void loadActiveTab(false);
    }
  };
})();
