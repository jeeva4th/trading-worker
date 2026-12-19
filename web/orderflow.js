/* AetherQuant Order Flow Terminal — Full Port of order-flow-screener + Indian Indices */
(function () {
  const state = {
    initialized: false,
    symbol: 'BTC/USDT',
    timeframe: '15m',
    preset: 'all', // all | order-flow | liquidity | volatility | scalper | surfaces
    fpMode: 'bidask', // bidask | delta | volume
    cvdMode: 'spotperp', // session | spotperp
    tapeFilter: 'all', // all | 2x | 5x | blocks
    surfaceKind: 'liquidity', // liquidity | liquidation | flow | funding_oi
    surfaceScale: 'linear', // linear | sqrt
    screenerFilter: 'all', // all | global | india
    toggles: {
      vwap: true,
      profile: true,
      heatmap: true,
      prior: true,
      micro: true
    },
    fpView: {
      offsetCols: 0,
      priceZoom: 1,
      colZoom: 1,
      dragging: false,
      dragMode: 'pan',
      lastX: 0,
      lastY: 0,
      hoverX: null,
      hoverY: null,
      clientX: 0,
      clientY: 0
    },
    liqHover: { x: null, y: null, clientX: 0, clientY: 0 },
    depthHover: { x: null, y: null, clientX: 0, clientY: 0 },
    cam3d: {
      yaw: -0.72,
      pitch: 0.52,
      distance: 3.9,
      dragging: false,
      lastX: 0,
      lastY: 0,
      hoverInfo: null
    },
    data: null,
    screenerRows: [],
    catalog: null,
    loading: false,
    pendingRefresh: false
  };

  function ccy(meta) {
    return meta?.currency === 'INR' ? '₹' : '$';
  }

  function fmtCompact(val, prefix = '$') {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
    const n = Number(val);
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(n);
    if (prefix === '₹') {
      if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)}Cr`;
      if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)}L`;
      if (abs >= 1e3) return `${sign}₹${(abs / 1e3).toFixed(1)}K`;
      return `${sign}₹${abs.toFixed(0)}`;
    }
    if (abs >= 1e9) return `${sign}${prefix}${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}${prefix}${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${sign}${prefix}${(abs / 1e3).toFixed(1)}K`;
    return `${sign}${prefix}${abs.toFixed(0)}`;
  }

  function fmtPx(val, decimals = 2) {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
    return Number(val).toLocaleString('en-US', {
      minimumFractionDigits: Math.min(4, decimals),
      maximumFractionDigits: Math.min(4, decimals)
    });
  }

  function showOfsTooltip(clientX, clientY, html) {
    const tip = document.getElementById('ofs-tooltip');
    if (!tip) return;
    tip.innerHTML = html;
    tip.style.display = 'block';
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.min(vw - 290, Math.max(8, clientX + 14));
    const top = Math.min(vh - 180, Math.max(8, clientY + 14));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function hideOfsTooltip() {
    const tip = document.getElementById('ofs-tooltip');
    if (tip) tip.style.display = 'none';
  }

  function fmtTime(ts) {
    if (!ts) return '--:--';
    const d = new Date(ts);
    return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function setupCanvas(canvas, minH = 180) {
    if (!canvas) return null;
    const rect = canvas.parentElement?.getBoundingClientRect();
    const w = Math.max(260, Math.floor(rect?.width || canvas.clientWidth || 420));
    const h = Math.max(minH, Math.floor(Number(canvas.dataset.height || minH)));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function applyWorkspacePreset() {
    const p = state.preset;
    const show = (id, vis) => {
      const el = document.getElementById(id);
      if (el) el.style.display = vis ? '' : 'none';
    };
    show('ofs-panel-footprint', p !== 'surfaces');
    show('ofs-panel-dom', p === 'all' || p === 'order-flow' || p === 'liquidity' || p === 'scalper');
    show('ofs-panel-tape', p === 'all' || p === 'order-flow' || p === 'volatility' || p === 'scalper');
    show('ofs-panel-depth', p === 'all' || p === 'liquidity');
    show('ofs-panel-obi', p === 'all' || p === 'order-flow' || p === 'liquidity' || p === 'scalper');
    show('ofs-panel-cvd', p === 'all' || p === 'order-flow');
    show('ofs-panel-volz', p === 'all' || p === 'order-flow' || p === 'volatility');
    show('ofs-panel-rv', p === 'all' || p === 'volatility');
    show('ofs-panel-oi', p === 'all' || p === 'volatility' || p === 'order-flow');
    show('ofs-panel-liqmap', p === 'all' || p === 'order-flow' || p === 'liquidity');
    show('ofs-panel-venues', p === 'all' || p === 'liquidity');
    show('ofs-panel-3d', p === 'all' || p === 'surfaces');

    document.querySelectorAll('[data-ofs-preset]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.ofsPreset === p);
    });
  }

  async function loadCatalog() {
    if (state.catalog) return state.catalog;
    try {
      const res = await fetch('/api/orderflow/symbols');
      if (!res.ok) return null;
      const data = await res.json();
      state.catalog = data;
      const sel = document.getElementById('ofs-symbol-select');
      if (sel && data) {
        const currentVal = state.symbol;
        const globalOpts = (data.global || []).map(g =>
          `<option value="${g.symbol}">${g.symbol} — ${g.name}</option>`
        ).join('');
        const indiaCore = (data.india || []).filter(i => i.isCore);
        const indiaOther = (data.india || []).filter(i => !i.isCore);
        const indiaCoreOpts = indiaCore.map(i =>
          `<option value="${i.symbol}">🇮🇳 ${i.symbol} — ${i.displayName}</option>`
        ).join('');
        const indiaOtherOpts = indiaOther.map(i =>
          `<option value="${i.symbol}">🇮🇳 ${i.symbol} — ${i.displayName} (${i.category})</option>`
        ).join('');
        sel.innerHTML = `
          <optgroup label="Global · Crypto &amp; Gold">${globalOpts}</optgroup>
          <optgroup label="India · Core Indices">${indiaCoreOpts}</optgroup>
          <optgroup label="India · Broad, Sectoral &amp; BSE Indices">${indiaOtherOpts}</optgroup>
        `;
        if (Array.from(sel.options).some(o => o.value === currentVal)) {
          sel.value = currentVal;
        } else {
          const opt = document.createElement('option');
          opt.value = currentVal;
          opt.textContent = currentVal;
          sel.appendChild(opt);
          sel.value = currentVal;
        }
      }
      return data;
    } catch {
      return null;
    }
  }

  function renderKpis(d) {
    const k = d.kpi;
    const m = d.meta;
    const sym = ccy(m);
    const dec = m.decimals ?? 2;
    const snap = d.snapshot;

    const biasEl = document.getElementById('ofs-bias-pill');
    if (biasEl) {
      biasEl.textContent = `${snap.flowBias} (${snap.flowConfidence}%)`;
      biasEl.className = `regime-tag ${snap.flowBias === 'BULLISH' ? 'bull' : snap.flowBias === 'BEARISH' ? 'bear' : 'chop'}`;
    }
    const srcEl = document.getElementById('ofs-source-pill');
    if (srcEl) {
      srcEl.textContent = `${m.source} · ${m.displayName || m.symbol} · ${m.timeframe}`;
    }
    const updEl = document.getElementById('ofs-updated-at');
    if (updEl) updEl.textContent = `Updated ${new Date(m.timestamp || Date.now()).toLocaleTimeString()}`;

    const setEl = (id, text, color) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      if (color) el.style.color = color;
    };

    setEl('ofs-kpi-price', `${sym}${fmtPx(k.lastPrice, dec)} (${k.changePct >= 0 ? '+' : ''}${k.changePct}%)`, k.changePct >= 0 ? '#6ee7b7' : '#fda4af');
    setEl('ofs-kpi-range', `${k.rangeBps.toFixed(0)} bp (${fmtPx(k.sessionLow, dec)}–${fmtPx(k.sessionHigh, dec)})`);
    setEl('ofs-kpi-vwap', `${sym}${fmtPx(k.vwap, dec)} (${k.vwapSigma >= 0 ? '+' : ''}${k.vwapSigma}σ)`);
    setEl('ofs-kpi-poc', `${sym}${fmtPx(k.poc, dec)} · VA ${fmtPx(k.val, dec)}–${fmtPx(k.vah, dec)}`);

    const obiPct = (k.bookImbalance * 100).toFixed(1);
    setEl('ofs-kpi-obi', `${Number(obiPct) >= 0 ? '+' : ''}${obiPct}% · Spr ${k.spreadBps}bp`, Number(obiPct) >= 0 ? '#6ee7b7' : '#fda4af');

    const deltaSign = k.delta >= 0 ? '+' : '';
    setEl('ofs-kpi-cvd', `${deltaSign}${fmtCompact(k.cvd, sym)} · ${k.buySharePct}% Buy`, k.delta >= 0 ? '#6ee7b7' : '#fda4af');

    if (m.marketType === 'india_index' || m.marketType === 'india_equity') {
      const pcrTxt = k.pcrOi !== null ? `PCR ${k.pcrOi} · MP ${k.maxPainStrike ?? '—'}` : `${k.oiRegime}`;
      setEl('ofs-kpi-oi', `${fmtCompact(k.openInterestUsd, sym)} · ${pcrTxt}`);
    } else {
      const fr = k.fundingRatePct !== null ? `${k.fundingRatePct >= 0 ? '+' : ''}${k.fundingRatePct}%` : '--';
      setEl('ofs-kpi-oi', `${fmtCompact(k.openInterestUsd, sym)} · FR ${fr} (${k.oiRegime})`);
    }

    setEl('ofs-kpi-rv', `${k.realizedVolPct}% (${k.realizedVolRegime}) · ATR ${fmtPx(k.atr14, dec)}`);
    setEl('ofs-kpi-signal', `Z ${k.volumeZScore >= 0 ? '+' : ''}${k.volumeZScore}σ · ${snap.microstructureSignal}`, k.volumeZScore >= 1.5 ? '#fbbf24' : '#e2e8f0');

    // Populate Microstructure Intelligence Strip
    const setPill = (id, html, tone) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.innerHTML = html;
      el.className = `ofs-micro-pill${tone ? ` ${tone}` : ''}`;
    };
    const mp = k.microprice ?? k.lastPrice;
    setPill('ofs-pill-microprice', `μPrice <strong>${sym}${fmtPx(mp, dec)}</strong>`, mp >= k.lastPrice ? 'bull' : 'bear');
    const skew10 = typeof snap.depthSkew10bp === 'number' ? snap.depthSkew10bp * 100 : (k.bookImbalance * 100);
    setPill('ofs-pill-skew', `±10bp Skew <strong>${skew10 >= 0 ? '+' : ''}${skew10.toFixed(1)}%</strong>`, skew10 >= 12 ? 'bull' : skew10 <= -12 ? 'bear' : '');
    const tbs = k.takerBuySellRatio;
    setPill('ofs-pill-taker', `Taker B/S <strong>${tbs != null ? `${tbs.toFixed(2)}x` : `${k.buySharePct}%`}</strong>`, tbs != null ? (tbs >= 1.08 ? 'bull' : tbs <= 0.92 ? 'bear' : '') : '');
    const lsr = k.longShortRatio;
    setPill('ofs-pill-ls', `Top L/S <strong>${lsr != null ? lsr.toFixed(2) : '—'}</strong>`, lsr != null ? (lsr >= 2.2 ? 'warn' : '') : '');
    const absCnt = k.absorptionCount ?? 0;
    setPill('ofs-pill-absorb', `Absorption <strong>${absCnt}</strong>`, absCnt > 0 ? 'warn' : '');
    const divCnt = k.deltaDivergenceCount ?? 0;
    setPill('ofs-pill-div', `Delta Div <strong>${divCnt}</strong>`, divCnt > 0 ? 'warn' : '');
    const drv = d.cvdMeta?.driver || 'BALANCED';
    setPill('ofs-pill-driver', `Driver <strong>${drv}</strong> · ${d.cvdMeta?.divergence || 'ALIGNED'}`, drv === 'SPOT_LED' ? 'bull' : drv === 'PERP_LED' ? 'warn' : '');
  }

  // ── 1. FOOTPRINT CHART + SESSION VOLUME PROFILE + HEATMAP + VWAP + PRIOR LEVELS ──
  function drawFootprintChart() {
    const canvas = document.getElementById('ofs-footprint-canvas');
    const d = state.data;
    if (!canvas || !d || !d.footprintCandles?.length) return;
    const setup = setupCanvas(canvas, 440);
    if (!setup) return;
    const { ctx, w, h } = setup;

    const barsAll = d.footprintCandles;
    const dec = d.meta.decimals ?? 2;
    const colW = Math.max(58, Math.min(180, 96 * state.fpView.colZoom));
    const profileW = state.toggles.profile ? 94 : 0;
    const axisW = 72;
    const headerH = 22;
    const summaryRows = 4;
    const summaryRowH = 16;
    const summaryH = summaryRows * summaryRowH;
    const plotL = profileW + 6;
    const plotR = w - axisW;
    const plotT = headerH;
    const plotB = h - summaryH;
    const plotW = Math.max(120, plotR - plotL);
    const plotH = Math.max(120, plotB - plotT);

    const maxVisibleCols = Math.max(3, Math.floor(plotW / colW));
    const maxOffset = Math.max(0, barsAll.length - maxVisibleCols);
    state.fpView.offsetCols = Math.max(0, Math.min(maxOffset, state.fpView.offsetCols));
    const endIdx = barsAll.length - Math.floor(state.fpView.offsetCols);
    const startIdx = Math.max(0, endIdx - maxVisibleCols);
    const visBars = barsAll.slice(startIdx, endIdx);
    if (!visBars.length) return;

    let priceMin = Infinity;
    let priceMax = -Infinity;
    for (const b of visBars) {
      if (b.low < priceMin) priceMin = b.low;
      if (b.high > priceMax) priceMax = b.high;
    }
    const midP = (priceMin + priceMax) / 2;
    const halfSpan = Math.max(d.meta.tickSize * 4, ((priceMax - priceMin) / 2) * 1.12) / state.fpView.priceZoom;
    const pMin = midP - halfSpan;
    const pMax = midP + halfSpan;
    const priceY = p => plotT + ((pMax - p) / Math.max(1e-9, pMax - pMin)) * plotH;

    // Background obsidian panel
    ctx.fillStyle = '#090c13';
    ctx.fillRect(0, 0, w, h);

    // Value Area shading (VAL..VAH) across plot
    if (state.toggles.profile && d.sessionProfile?.vah && d.sessionProfile?.val) {
      const yVah = Math.max(plotT, priceY(d.sessionProfile.vah));
      const yVal = Math.min(plotB, priceY(d.sessionProfile.val));
      if (yVal > yVah) {
        ctx.fillStyle = 'rgba(230, 211, 163, 0.035)';
        ctx.fillRect(plotL, yVah, plotW, yVal - yVah);
      }
    }

    // Price grid lines & right axis labels
    ctx.font = '10px "JetBrains Mono", monospace';
    const gridSteps = 7;
    for (let i = 0; i <= gridSteps; i++) {
      const p = pMin + (i / gridSteps) * (pMax - pMin);
      const y = priceY(p);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.beginPath();
      ctx.moveTo(plotL, y);
      ctx.lineTo(plotR, y);
      ctx.stroke();

      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'left';
      ctx.fillText(fmtPx(p, dec), plotR + 6, y + 3);
    }

    // Session Volume Profile on left (with HVN highlight + Value Area emphasis)
    if (state.toggles.profile && d.sessionProfile?.bins?.length) {
      const bins = d.sessionProfile.bins.filter(b => b.price >= pMin && b.price <= pMax);
      const maxProfVol = Math.max(1, ...bins.map(b => b.totalVolume));
      const rowPx = Math.max(3, Math.min(12, plotH / Math.max(12, bins.length)));
      for (const b of bins) {
        const y = priceY(b.price) - rowPx / 2;
        const totalW = (b.totalVolume / maxProfVol) * (profileW - 10);
        const buyW = totalW * (b.buyVolume / Math.max(1, b.totalVolume));
        const sellW = totalW - buyW;
        const alpha = b.nodeType === 'HVN' ? 0.58 : b.inValueArea ? 0.42 : 0.20;
        ctx.fillStyle = `rgba(62, 207, 142, ${alpha})`;
        ctx.fillRect(4, y, buyW, rowPx - 1);
        ctx.fillStyle = `rgba(244, 86, 107, ${alpha})`;
        ctx.fillRect(4 + buyW, y, sellW, rowPx - 1);
        if (b.nodeType === 'HVN') {
          ctx.fillStyle = 'rgba(230, 211, 163, 0.45)';
          ctx.fillRect(4, y, Math.max(3, totalW), 1);
        }
      }

      // POC / VAH / VAL lines
      const drawLevelLine = (price, label, color, dash = []) => {
        if (!price || price < pMin || price > pMax) return;
        const y = priceY(price);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(4, y);
        ctx.lineTo(plotR, y);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.fillText(label, 6, y - 3);
        ctx.restore();
      };
      drawLevelLine(d.sessionProfile.poc, 'POC', '#e6d3a3', []);
      drawLevelLine(d.sessionProfile.vah, 'VAH', 'rgba(230, 211, 163, 0.55)', [4, 4]);
      drawLevelLine(d.sessionProfile.val, 'VAL', 'rgba(230, 211, 163, 0.55)', [4, 4]);
    }

    // Prior session levels (pPOC, pVAH, pVAL, pVWAP)
    if (state.toggles.prior && d.priorLevels) {
      const priorDefs = [
        [d.priorLevels.pPOC, 'pPOC', '#38bdf8'],
        [d.priorLevels.pVAH, 'pVAH', 'rgba(56, 189, 248, 0.55)'],
        [d.priorLevels.pVAL, 'pVAL', 'rgba(56, 189, 248, 0.55)'],
        [d.priorLevels.pVWAP, 'pVWAP', '#a78bfa']
      ];
      for (const [val, lbl, col] of priorDefs) {
        if (val && val >= pMin && val <= pMax) {
          const y = priceY(val);
          ctx.save();
          ctx.strokeStyle = col;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(plotL, y);
          ctx.lineTo(plotR, y);
          ctx.stroke();
          ctx.fillStyle = col;
          ctx.textAlign = 'right';
          ctx.fillText(lbl, plotR - 4, y - 3);
          ctx.restore();
        }
      }
    }

    // Footprint columns
    const actualColW = plotW / visBars.length;
    const globalMaxCell = Math.max(1, ...visBars.map(b => b.maxLevelVolume || 1));

    visBars.forEach((bar, idx) => {
      const x = plotL + idx * actualColW;
      const stripW = 7;
      const cellX = x + stripW + 3;
      const cellW = Math.max(24, actualColW - stripW - 6);

      // Time header (+ live tick dot if bar uses real aggTrades)
      ctx.fillStyle = bar.hasLiveTrades ? '#38bdf8' : '#94a3b8';
      ctx.textAlign = 'center';
      ctx.fillText(`${bar.hasLiveTrades ? '● ' : ''}${fmtTime(bar.openTime)}`, x + actualColW / 2, 14);

      // OHLC candle strip
      const yHigh = priceY(bar.high);
      const yLow = priceY(bar.low);
      const yOpen = priceY(bar.open);
      const yClose = priceY(bar.close);
      const bull = bar.close >= bar.open;
      ctx.strokeStyle = bull ? '#10b981' : '#f43f5e';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x + stripW / 2, yHigh);
      ctx.lineTo(x + stripW / 2, yLow);
      ctx.stroke();
      ctx.fillStyle = bull ? '#10b981' : '#f43f5e';
      const bodyTop = Math.min(yOpen, yClose);
      const bodyH = Math.max(2, Math.abs(yClose - yOpen));
      ctx.fillRect(x + 1, bodyTop, stripW - 2, bodyH);

      // Levels inside candle
      const levels = bar.levels || [];
      const rowH = Math.max(10, Math.min(20, (Math.abs(yLow - yHigh) + 10) / Math.max(1, levels.length)));

      for (const lv of levels) {
        const cy = priceY(lv.price);
        if (cy < plotT || cy > plotB) continue;
        const ry = cy - rowH / 2;

        // Traded volume heat
        if (state.toggles.heatmap) {
          const t = Math.min(1, lv.totalVolume / globalMaxCell);
          ctx.fillStyle = `rgba(148, 163, 184, ${0.03 + 0.22 * t * t})`;
          ctx.fillRect(cellX, ry, cellW, rowH - 1);
        }

        // Imbalance fill
        if (lv.imbalance === 'buy') {
          ctx.fillStyle = 'rgba(16, 185, 129, 0.20)';
          ctx.fillRect(cellX, ry, cellW, rowH - 1);
        } else if (lv.imbalance === 'sell') {
          ctx.fillStyle = 'rgba(244, 63, 94, 0.20)';
          ctx.fillRect(cellX, ry, cellW, rowH - 1);
        }

        // Candle POC outline
        if (lv.isPoc) {
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 1;
          ctx.strokeRect(cellX, ry, cellW, rowH - 1);
        }

        // Text inside cell if space permits
        if (rowH >= 11 && cellW >= 42) {
          ctx.font = '9px "JetBrains Mono", monospace';
          if (state.fpMode === 'bidask') {
            ctx.textAlign = 'right';
            ctx.fillStyle = lv.imbalance === 'sell' ? '#fda4af' : '#cbd5e1';
            ctx.fillText(Math.round(lv.bidVolume).toString(), cellX + cellW / 2 - 3, cy + 3);
            ctx.fillStyle = 'rgba(148,163,184,0.45)';
            ctx.textAlign = 'center';
            ctx.fillText('×', cellX + cellW / 2, cy + 3);
            ctx.textAlign = 'left';
            ctx.fillStyle = lv.imbalance === 'buy' ? '#6ee7b7' : '#cbd5e1';
            ctx.fillText(Math.round(lv.askVolume).toString(), cellX + cellW / 2 + 4, cy + 3);
          } else if (state.fpMode === 'delta') {
            ctx.textAlign = 'center';
            ctx.fillStyle = lv.delta >= 0 ? '#6ee7b7' : '#fda4af';
            ctx.fillText(`${lv.delta >= 0 ? '+' : ''}${Math.round(lv.delta)}`, cellX + cellW / 2, cy + 3);
          } else {
            ctx.textAlign = 'center';
            ctx.fillStyle = '#e2e8f0';
            ctx.fillText(Math.round(lv.totalVolume).toString(), cellX + cellW / 2, cy + 3);
          }
        }
      }

      // Stacked imbalance side markers
      if (state.toggles.micro && bar.stackedImbalances?.length) {
        for (const st of bar.stackedImbalances) {
          const y1 = priceY(st.endPrice);
          const y2 = priceY(st.startPrice);
          ctx.fillStyle = st.side === 'buy' ? '#10b981' : '#f43f5e';
          ctx.fillRect(cellX + cellW + 1, Math.min(y1, y2) - 3, 3, Math.max(6, Math.abs(y2 - y1) + 6));
        }
      }

      // Absorption, Big-Print, Delta Divergence & Unfinished Auction markers
      if (state.toggles.micro) {
        for (const abs of bar.absorptionEvents || []) {
          const ay = priceY(abs.price);
          ctx.fillStyle = abs.side === 'buy' ? 'rgba(62,207,142,0.28)' : 'rgba(244,86,107,0.28)';
          ctx.strokeStyle = abs.side === 'buy' ? '#3ecf8e' : '#f4566b';
          ctx.fillRect(cellX, ay - 6, 26, 12);
          ctx.strokeRect(cellX, ay - 6, 26, 12);
          ctx.fillStyle = '#f8fafc';
          ctx.font = '8px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillText('ABS', cellX + 13, ay + 3);
        }
        for (const bp of bar.bigPrints || []) {
          const by = priceY(bp.price);
          const r = Math.max(6, Math.min(13, 4 + bp.ratioAvg * 2));
          ctx.beginPath();
          ctx.arc(cellX + cellW / 2, by, r, 0, Math.PI * 2);
          ctx.fillStyle = bp.side === 'buy' ? 'rgba(62,207,142,0.28)' : 'rgba(244,86,107,0.28)';
          ctx.fill();
          ctx.strokeStyle = bp.side === 'buy' ? '#3ecf8e' : '#f4566b';
          ctx.stroke();
        }
        if (bar.deltaDivergence === 'BULLISH_DIV' || bar.deltaDivergence === 'BEARISH_DIV') {
          const isBullDiv = bar.deltaDivergence === 'BULLISH_DIV';
          const dy = isBullDiv ? Math.min(plotB - 8, yLow + 11) : Math.max(plotT + 10, yHigh - 6);
          ctx.fillStyle = isBullDiv ? '#3ecf8e' : '#f4566b';
          ctx.font = 'bold 8px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillText(isBullDiv ? 'DIV▲' : 'DIV▼', cellX + cellW / 2, dy);
        }
        if (bar.unfinishedAuctionHigh) {
          ctx.fillStyle = '#f5a524';
          ctx.fillRect(cellX, yHigh - 2, cellW, 2);
        }
        if (bar.unfinishedAuctionLow) {
          ctx.fillStyle = '#f5a524';
          ctx.fillRect(cellX, yLow, cellW, 2);
        }
      }

      // Summary rows at bottom
      const sumVals = [
        Math.round(bar.volume).toString(),
        `${bar.delta >= 0 ? '+' : ''}${Math.round(bar.delta)}`,
        `${bar.cumulativeDelta >= 0 ? '+' : ''}${Math.round(bar.cumulativeDelta)}`,
        String(bar.tradeCount)
      ];
      sumVals.forEach((sv, rIdx) => {
        const sy = plotB + rIdx * summaryRowH;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
        ctx.fillRect(x, sy, actualColW - 1, summaryRowH - 1);
        ctx.font = '9px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = rIdx === 1 || rIdx === 2
          ? (sv.startsWith('+') ? '#6ee7b7' : '#fda4af')
          : '#cbd5e1';
        ctx.fillText(sv, x + actualColW / 2, sy + 11);
      });
    });

    // Summary row titles on left
    ['Vol', 'Delta', 'CVD', 'Trades'].forEach((lbl, rIdx) => {
      const sy = plotB + rIdx * summaryRowH;
      ctx.fillStyle = '#94a3b8';
      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(lbl, 6, sy + 11);
    });

    // Session VWAP & bands path across visible bars
    if (state.toggles.vwap && visBars.length > 1) {
      const drawPath = (getter, color, dash = []) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = dash.length ? 1 : 1.8;
        ctx.setLineDash(dash);
        ctx.beginPath();
        visBars.forEach((b, i) => {
          const px = plotL + (i + 0.5) * actualColW;
          const py = priceY(getter(b));
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
        ctx.restore();
      };
      drawPath(b => b.vwap, '#facc15', []);
      drawPath(b => b.vwapUpper1, 'rgba(250, 204, 21, 0.45)', [4, 4]);
      drawPath(b => b.vwapLower1, 'rgba(250, 204, 21, 0.45)', [4, 4]);
    }

    // Last price horizontal badge
    const lastP = d.kpi.lastPrice;
    if (lastP >= pMin && lastP <= pMax) {
      const ly = priceY(lastP);
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(plotL, ly);
      ctx.lineTo(plotR, ly);
      ctx.stroke();
      ctx.fillStyle = '#0284c7';
      ctx.fillRect(plotR + 2, ly - 8, axisW - 4, 16);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(fmtPx(lastP, dec), plotR + 6, ly + 3);
      ctx.restore();
    }

    // Hover crosshair + floating tooltip
    if (state.fpView.hoverX !== null && state.fpView.hoverY !== null) {
      const hx = state.fpView.hoverX;
      const hy = state.fpView.hoverY;
      if (hx >= plotL && hx <= plotR && hy >= plotT && hy <= plotB) {
        ctx.save();
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.32)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, plotT);
        ctx.lineTo(hx, plotB);
        ctx.moveTo(plotL, hy);
        ctx.lineTo(plotR, hy);
        ctx.stroke();
        ctx.restore();

        const colIdx = Math.min(visBars.length - 1, Math.max(0, Math.floor((hx - plotL) / actualColW)));
        const bar = visBars[colIdx];
        const hoverPrice = pMax - ((hy - plotT) / plotH) * (pMax - pMin);
        const infoEl = document.getElementById('ofs-fp-hover');
        if (infoEl && bar) {
          infoEl.textContent = `${fmtTime(bar.openTime)} · O ${fmtPx(bar.open, dec)} H ${fmtPx(bar.high, dec)} L ${fmtPx(bar.low, dec)} C ${fmtPx(bar.close, dec)} · Delta ${bar.delta >= 0 ? '+' : ''}${Math.round(bar.delta)} · Cursor ${fmtPx(hoverPrice, dec)}`;
        }
        if (bar && state.fpView.clientX) {
          const nearestLv = (bar.levels || []).reduce((best, lv) =>
            (!best || Math.abs(lv.price - hoverPrice) < Math.abs(best.price - hoverPrice)) ? lv : best, null);
          const lvHtml = nearestLv
            ? `<div style="margin-top:4px;padding-top:4px;border-top:1px solid rgba(148,163,184,0.2);">Level <strong>${fmtPx(nearestLv.price, dec)}</strong>${nearestLv.isPoc ? ' <span style="color:#e6d3a3;">POC</span>' : ''}<br/>Bid ${Math.round(nearestLv.bidVolume)} × Ask ${Math.round(nearestLv.askVolume)} (Δ ${nearestLv.delta >= 0 ? '+' : ''}${Math.round(nearestLv.delta)})</div>`
            : '';
          showOfsTooltip(state.fpView.clientX, state.fpView.clientY, `
            <div style="color:#7dd3fc;font-weight:700;">${fmtTime(bar.openTime)} ${bar.hasLiveTrades ? '● LIVE TICKS' : '· VSA'}</div>
            <div>O ${fmtPx(bar.open, dec)} · H ${fmtPx(bar.high, dec)}<br/>L ${fmtPx(bar.low, dec)} · C ${fmtPx(bar.close, dec)}</div>
            <div style="color:${bar.delta >= 0 ? '#6ee7b7' : '#fda4af'};">Delta ${bar.delta >= 0 ? '+' : ''}${Math.round(bar.delta)} · CVD ${Math.round(bar.cumulativeDelta)}</div>
            ${bar.deltaDivergence && bar.deltaDivergence !== 'NONE' ? `<div style="color:#fcd34d;">⚡ ${bar.deltaDivergence}</div>` : ''}
            ${lvHtml}
          `);
        }
      } else {
        hideOfsTooltip();
      }
    }
  }

  // ── 2. L2 ORDER BOOK (DOM LADDER) ──
  function renderOrderBook() {
    const domEl = document.getElementById('ofs-dom-panel');
    const d = state.data;
    if (!domEl || !d?.orderBook) return;
    const ob = d.orderBook;
    const sym = ccy(d.meta);
    const dec = d.meta.decimals ?? 2;
    const maxUsd = Math.max(1, ...ob.bids.map(b => b.usd), ...ob.asks.map(a => a.usd));

    const asksHtml = ob.asks.slice(0, 8).reverse().map(a => {
      const w = Math.min(100, Math.round((a.usd / maxUsd) * 100));
      const wall = a.isWall ? '<span style="color:#f5a524;font-size:9px;margin-left:4px;">WALL</span>' : '';
      return `<div class="ofs-dom-row" style="background:linear-gradient(90deg,transparent ${100 - w}%,rgba(244,86,107,0.22) ${100 - w}%);"><span style="color:#fda4af;">${fmtPx(a.price, dec)}${wall}</span><span class="muted">${a.qty.toFixed(2)}</span><span>${fmtCompact(a.usd, sym)}</span></div>`;
    }).join('');

    const bidsHtml = ob.bids.slice(0, 8).map(b => {
      const w = Math.min(100, Math.round((b.usd / maxUsd) * 100));
      const wall = b.isWall ? '<span style="color:#f5a524;font-size:9px;margin-left:4px;">WALL</span>' : '';
      return `<div class="ofs-dom-row" style="background:linear-gradient(90deg,rgba(62,207,142,0.22) ${w}%,transparent ${w}%);"><span style="color:#6ee7b7;">${fmtPx(b.price, dec)}${wall}</span><span class="muted">${b.qty.toFixed(2)}</span><span>${fmtCompact(b.usd, sym)}</span></div>`;
    }).join('');

    const bidPct = (ob.bidDepthTotal + ob.askDepthTotal) > 0
      ? Math.round((ob.bidDepthTotal / (ob.bidDepthTotal + ob.askDepthTotal)) * 100)
      : 50;

    domEl.innerHTML = `
      <div style="display:flex;justify-content:space-between;font-size:10px;color:#94a3b8;margin-bottom:4px;">
        <span>Bid ${bidPct}% (${fmtCompact(ob.bidDepthTotal, sym)})</span>
        <span>μ ${fmtPx(ob.microprice, dec)}</span>
        <span>Ask ${100 - bidPct}% (${fmtCompact(ob.askDepthTotal, sym)})</span>
      </div>
      <div style="height:5px;border-radius:4px;overflow:hidden;display:flex;margin-bottom:6px;background:rgba(148,163,184,0.12);">
        <div style="width:${bidPct}%;background:#10b981;"></div>
        <div style="width:${100 - bidPct}%;background:#f43f5e;"></div>
      </div>
      ${asksHtml}
      <div style="border-top:1px dashed rgba(148,163,184,0.3);margin:4px 0;padding:2px 0;text-align:center;color:#e2e8f0;font-size:10px;">MID ${fmtPx(ob.midPrice, dec)} · SPREAD ${ob.spreadBps} bps</div>
      ${bidsHtml}
    `;
  }

  // ── 3. TIME & SALES (WHALE TAPE) ──
  function renderTape() {
    const tapeEl = document.getElementById('ofs-tape-panel');
    const d = state.data;
    if (!tapeEl || !d?.recentTape) return;
    const sym = ccy(d.meta);
    const dec = d.meta.decimals ?? 2;

    const filtered = d.recentTape.filter(t => {
      if (state.tapeFilter === '2x') return t.ratioAvg >= 2;
      if (state.tapeFilter === '5x') return t.ratioAvg >= 5;
      if (state.tapeFilter === 'blocks') return t.isBlock || t.isLiq;
      return true;
    });

    const rowsHtml = filtered.slice(0, 16).map(t => {
      const col = t.side === 'BUY' ? '#3ecf8e' : '#f4566b';
      const badge = t.isLiq ? '<span style="color:#f5a524;font-size:9px;"> LIQ</span>' : t.isBlock ? '<span style="color:#38bdf8;font-size:9px;"> BLK</span>' : '';
      return `<div class="ofs-tape-row" style="background:${t.isLiq ? 'rgba(245,165,36,0.09)' : t.isBlock ? 'rgba(56,189,248,0.07)' : 'transparent'};"><span style="color:${col};font-weight:700;">${t.side}${badge}</span><span>${fmtPx(t.price, dec)}</span><span>${fmtCompact(t.usd, sym)}</span><span class="muted" style="text-align:right;">${fmtTime(t.time)}</span></div>`;
    }).join('');

    tapeEl.innerHTML = rowsHtml || '<span class="muted">No prints match current size filter.</span>';
  }

  // ── 4. MARKET DEPTH STEP CURVE CHART ──
  function drawMarketDepthChart() {
    const canvas = document.getElementById('ofs-depth-canvas');
    const d = state.data;
    if (!canvas || !d?.depthCurve) return;
    const setup = setupCanvas(canvas, 185);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const dc = d.depthCurve;
    const sym = ccy(d.meta);
    const metaEl = document.getElementById('ofs-depth-meta');
    if (metaEl) metaEl.textContent = `±10bp ${dc.ratio10bp}x · ±25bp ${dc.ratio25bp}x`;

    const pad = { l: 46, r: 12, t: 16, b: 22 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const bids = [...dc.bids].sort((a, b) => a.price - b.price);
    const asks = [...dc.asks].sort((a, b) => a.price - b.price);
    const allPts = [...bids, ...asks];
    if (!allPts.length) return;

    const minP = Math.min(...allPts.map(p => p.price));
    const maxP = Math.max(...allPts.map(p => p.price));
    const maxCum = Math.max(1, ...allPts.map(p => p.cumUsd));

    const xOf = p => pad.l + ((p - minP) / Math.max(1e-9, maxP - minP)) * pw;
    const yOf = v => pad.t + ph - (v / maxCum) * ph;

    // Grid
    ctx.strokeStyle = 'rgba(148,163,184,0.1)';
    ctx.font = '9px "JetBrains Mono", monospace';
    for (let i = 0; i <= 3; i++) {
      const val = (maxCum * i) / 3;
      const y = yOf(val);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'right';
      ctx.fillText(fmtCompact(val, sym), pad.l - 4, y + 3);
    }

    // Mid line
    const midX = xOf(dc.midPrice);
    ctx.strokeStyle = 'rgba(226,232,240,0.35)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(midX, pad.t);
    ctx.lineTo(midX, pad.t + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    // True Bid Step Curve (cumulative bids descending from mid)
    if (bids.length) {
      const drawBidSteps = () => {
        ctx.beginPath();
        bids.forEach((b, i) => {
          const x = xOf(b.price);
          const y = yOf(b.cumUsd);
          if (i === 0) ctx.moveTo(x, y);
          else {
            ctx.lineTo(x, yOf(bids[i - 1].cumUsd));
            ctx.lineTo(x, y);
          }
        });
      };
      drawBidSteps();
      ctx.lineTo(xOf(bids[bids.length - 1].price), pad.t + ph);
      ctx.lineTo(xOf(bids[0].price), pad.t + ph);
      ctx.closePath();
      ctx.fillStyle = 'rgba(62, 207, 142, 0.22)';
      ctx.fill();

      drawBidSteps();
      ctx.strokeStyle = '#3ecf8e';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }

    // True Ask Step Curve
    if (asks.length) {
      const drawAskSteps = () => {
        ctx.beginPath();
        asks.forEach((a, i) => {
          const x = xOf(a.price);
          const y = yOf(a.cumUsd);
          if (i === 0) ctx.moveTo(x, y);
          else {
            ctx.lineTo(x, yOf(asks[i - 1].cumUsd));
            ctx.lineTo(x, y);
          }
        });
      };
      drawAskSteps();
      ctx.lineTo(xOf(asks[asks.length - 1].price), pad.t + ph);
      ctx.lineTo(xOf(asks[0].price), pad.t + ph);
      ctx.closePath();
      ctx.fillStyle = 'rgba(244, 86, 107, 0.22)';
      ctx.fill();

      drawAskSteps();
      ctx.strokeStyle = '#f4566b';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }

    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'center';
    ctx.fillText(`Mid ${fmtPx(dc.midPrice, d.meta.decimals)}`, midX, h - 6);

    if (state.depthHover.x !== null && state.depthHover.x >= pad.l && state.depthHover.x <= w - pad.r) {
      const hx = state.depthHover.x;
      const hoverP = minP + ((hx - pad.l) / Math.max(1, pw)) * (maxP - minP);
      const nearest = allPts.reduce((best, pt) =>
        (!best || Math.abs(pt.price - hoverP) < Math.abs(best.price - hoverP)) ? pt : best, null);
      ctx.strokeStyle = 'rgba(226,232,240,0.35)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, pad.t);
      ctx.lineTo(hx, pad.t + ph);
      ctx.stroke();
      ctx.setLineDash([]);
      if (nearest && state.depthHover.clientX) {
        const isBidSide = nearest.price <= dc.midPrice;
        showOfsTooltip(state.depthHover.clientX, state.depthHover.clientY, `
          <div style="color:${isBidSide ? '#6ee7b7' : '#fda4af'};font-weight:700;">${isBidSide ? 'BID DEPTH' : 'ASK DEPTH'}</div>
          <div>Price: ${fmtPx(nearest.price, d.meta.decimals)} (${nearest.bps} bps)</div>
          <div>Cumulative: ${fmtCompact(nearest.cumUsd, sym)}</div>
        `);
      }
    }
  }

  // ── 5. ORDER BOOK IMBALANCE (OBI) CHART ──
  function drawObiChart() {
    const canvas = document.getElementById('ofs-obi-canvas');
    const d = state.data;
    if (!canvas || !d?.obiSeries?.length) return;
    const setup = setupCanvas(canvas, 170);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pts = d.obiSeries;
    const pad = { l: 38, r: 10, t: 14, b: 20 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const zeroY = pad.t + ph / 2;
    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(pad.l, zeroY);
    ctx.lineTo(w - pad.r, zeroY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText('+1.0', pad.l - 4, pad.t + 8);
    ctx.fillText('0.0', pad.l - 4, zeroY + 3);
    ctx.fillText('-1.0', pad.l - 4, pad.t + ph);

    const barW = Math.max(2, (pw / pts.length) - 2);
    pts.forEach((p, i) => {
      const x = pad.l + (i / pts.length) * pw;
      const barH = (Math.abs(p.obi) * ph) / 2;
      ctx.fillStyle = p.obi >= 0 ? 'rgba(16, 185, 129, 0.78)' : 'rgba(244, 63, 94, 0.78)';
      ctx.fillRect(x, p.obi >= 0 ? zeroY - barH : zeroY, barW, Math.max(1, barH));
    });
  }

  // ── 6. CUMULATIVE DELTA (CVD) & SPOT vs PERP CVD CHART ──
  function drawCvdChart() {
    const canvas = document.getElementById('ofs-cvd-canvas');
    const d = state.data;
    if (!canvas || !d?.cvdSeries?.length) return;
    const setup = setupCanvas(canvas, 185);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pts = d.cvdSeries;
    const sym = ccy(d.meta);
    const metaEl = document.getElementById('ofs-cvd-meta');
    if (metaEl && d.cvdMeta) {
      metaEl.textContent = `${d.cvdMeta.driver} · ${d.cvdMeta.divergence}`;
    }

    const pad = { l: 52, r: 46, t: 16, b: 20 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const xOf = i => pad.l + (i / Math.max(1, pts.length - 1)) * pw;

    if (state.cvdMode === 'spotperp') {
      const vals = pts.flatMap(p => [p.spotCvd, p.perpCvd]);
      const minV = Math.min(0, ...vals);
      const maxV = Math.max(1, ...vals);
      const yOf = v => pad.t + ph - ((v - minV) / Math.max(1, maxV - minV)) * ph;

      const zeroY = yOf(0);
      ctx.strokeStyle = 'rgba(148,163,184,0.22)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.l, zeroY);
      ctx.lineTo(w - pad.r, zeroY);
      ctx.stroke();
      ctx.setLineDash([]);

      const drawLine = (key, col) => {
        ctx.beginPath();
        pts.forEach((p, i) => {
          const x = xOf(i);
          const y = yOf(p[key]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.stroke();
      };
      drawLine('spotCvd', '#10b981');
      drawLine('perpCvd', '#38bdf8');

      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.fillStyle = '#10b981';
      ctx.textAlign = 'left';
      ctx.fillText('● Spot CVD', pad.l + 4, pad.t + 10);
      ctx.fillStyle = '#38bdf8';
      ctx.fillText('● Perp / Futures CVD', pad.l + 78, pad.t + 10);

      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'right';
      ctx.fillText(fmtCompact(maxV, sym), pad.l - 4, pad.t + 8);
      ctx.fillText(fmtCompact(minV, sym), pad.l - 4, pad.t + ph);
    } else {
      const cvds = pts.map(p => p.cvd);
      const prices = pts.map(p => p.price);
      const minC = Math.min(...cvds);
      const maxC = Math.max(...cvds);
      const minP = Math.min(...prices);
      const maxP = Math.max(...prices);
      const yC = v => pad.t + ph - ((v - minC) / Math.max(1, maxC - minC)) * ph;
      const yP = v => pad.t + ph - ((v - minP) / Math.max(1e-9, maxP - minP)) * ph;

      ctx.beginPath();
      pts.forEach((p, i) => {
        const x = xOf(i);
        const y = yC(p.cvd);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      pts.forEach((p, i) => {
        const x = xOf(i);
        const y = yP(p.price);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.fillStyle = '#10b981';
      ctx.textAlign = 'left';
      ctx.fillText('● Session CVD', pad.l + 4, pad.t + 10);
      ctx.fillStyle = '#facc15';
      ctx.fillText('● Price', pad.l + 96, pad.t + 10);

      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'right';
      ctx.fillText(fmtCompact(maxC, sym), pad.l - 4, pad.t + 8);
      ctx.fillText(fmtCompact(minC, sym), pad.l - 4, pad.t + ph);
    }
  }

  // ── 7. VOLUME Z-SCORE CHART ──
  function drawVolumeZChart() {
    const canvas = document.getElementById('ofs-volz-canvas');
    const d = state.data;
    if (!canvas || !d?.volumeZSeries?.length) return;
    const setup = setupCanvas(canvas, 170);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pts = d.volumeZSeries;
    const pad = { l: 36, r: 10, t: 14, b: 20 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const minZ = Math.min(-2, ...pts.map(p => p.z));
    const maxZ = Math.max(3, ...pts.map(p => p.z));
    const yOf = z => pad.t + ph - ((z - minZ) / Math.max(1, maxZ - minZ)) * ph;
    const zeroY = yOf(0);
    const twoSigY = yOf(2);

    ctx.strokeStyle = 'rgba(251, 191, 36, 0.4)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(pad.l, twoSigY);
    ctx.lineTo(w - pad.r, twoSigY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.beginPath();
    ctx.moveTo(pad.l, zeroY);
    ctx.lineTo(w - pad.r, zeroY);
    ctx.stroke();

    const barW = Math.max(2, pw / pts.length - 1.5);
    pts.forEach((p, i) => {
      const x = pad.l + (i / pts.length) * pw;
      const y = yOf(p.z);
      ctx.fillStyle = p.z >= 2 ? '#f59e0b' : p.z >= 1 ? '#38bdf8' : p.z >= 0 ? 'rgba(16,185,129,0.65)' : 'rgba(244,63,94,0.55)';
      const top = Math.min(y, zeroY);
      const bh = Math.max(2, Math.abs(zeroY - y));
      ctx.fillRect(x, top, barW, bh);
    });

    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#fbbf24';
    ctx.textAlign = 'right';
    ctx.fillText('+2σ', pad.l - 4, twoSigY + 3);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('0', pad.l - 4, zeroY + 3);
  }

  // ── 8. REALIZED VOLATILITY & PARKINSON CHART ──
  function drawVolatilityChart() {
    const canvas = document.getElementById('ofs-rv-canvas');
    const d = state.data;
    if (!canvas || !d?.volatilitySeries?.length) return;
    const setup = setupCanvas(canvas, 170);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pts = d.volatilitySeries;
    const metaEl = document.getElementById('ofs-rv-meta');
    if (metaEl) metaEl.textContent = `${d.kpi.realizedVolRegime} · P${d.kpi.realizedVolPercentile} · Parkinson ${d.kpi.parkinsonPct}%`;

    const pad = { l: 40, r: 10, t: 16, b: 20 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    const vals = pts.flatMap(p => [p.rvPct, p.parkinsonPct]);
    const minV = Math.min(...vals) * 0.9;
    const maxV = Math.max(minV + 1, ...vals) * 1.05;
    const xOf = i => pad.l + (i / Math.max(1, pts.length - 1)) * pw;
    const yOf = v => pad.t + ph - ((v - minV) / (maxV - minV)) * ph;

    const drawCurve = (key, col) => {
      ctx.beginPath();
      pts.forEach((p, i) => {
        const x = xOf(i);
        const y = yOf(p[key]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.8;
      ctx.stroke();
    };
    drawCurve('rvPct', '#f59e0b');
    drawCurve('parkinsonPct', '#a78bfa');

    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#f59e0b';
    ctx.textAlign = 'left';
    ctx.fillText('● RV%', pad.l + 4, pad.t + 10);
    ctx.fillStyle = '#a78bfa';
    ctx.fillText('● Parkinson%', pad.l + 46, pad.t + 10);
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText(`${maxV.toFixed(1)}%`, pad.l - 4, pad.t + 8);
    ctx.fillText(`${minV.toFixed(1)}%`, pad.l - 4, pad.t + ph);
  }

  // ── 9. OPEN INTEREST & FUNDING / INDIA OPTIONS CHART ──
  function drawOiChart() {
    const canvas = document.getElementById('ofs-oi-canvas');
    const d = state.data;
    if (!canvas || !d?.oiFundingSeries?.length) return;
    const setup = setupCanvas(canvas, 170);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pts = d.oiFundingSeries;
    const sym = ccy(d.meta);
    const metaEl = document.getElementById('ofs-oi-meta');
    if (metaEl) {
      const chg = d.kpi.oiChange5mPct !== null ? `${d.kpi.oiChange5mPct >= 0 ? '+' : ''}${d.kpi.oiChange5mPct}%` : '--';
      metaEl.textContent = `${d.kpi.oiRegime} · ΔOI ${chg}`;
    }

    const pad = { l: 50, r: 12, t: 16, b: 20 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    const ois = pts.map(p => p.openInterestUsd);
    const minO = Math.min(...ois) * 0.98;
    const maxO = Math.max(minO + 1, ...ois) * 1.02;
    const prices = pts.map(p => p.price);
    const minP = Math.min(...prices);
    const maxP = Math.max(minP + 1e-6, ...prices);

    const xOf = i => pad.l + (i / Math.max(1, pts.length - 1)) * pw;
    const yO = v => pad.t + ph - ((v - minO) / (maxO - minO)) * ph;
    const yP = v => pad.t + ph - ((v - minP) / (maxP - minP)) * ph;

    // OI area
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = xOf(i);
      const y = yO(p.openInterestUsd);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.lineTo(xOf(pts.length - 1), pad.t + ph);
    ctx.lineTo(xOf(0), pad.t + ph);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.fill();

    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = xOf(i);
      const y = yO(p.openInterestUsd);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Price overlay
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = xOf(i);
      const y = yP(p.price);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.8)';
    ctx.lineWidth = 1.3;
    ctx.stroke();

    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#38bdf8';
    ctx.textAlign = 'left';
    ctx.fillText('● Open Interest', pad.l + 4, pad.t + 10);
    ctx.fillStyle = '#facc15';
    ctx.fillText('● Price', pad.l + 96, pad.t + 10);

    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText(fmtCompact(maxO, sym), pad.l - 4, pad.t + 8);
    ctx.fillText(fmtCompact(minO, sym), pad.l - 4, pad.t + ph);
  }

  // ── 10. LIQUIDATION HEATMAP + WAITING LIQUIDITY PROFILE ──
  function drawLiquidationHeatmap() {
    const canvas = document.getElementById('ofs-liqmap-canvas');
    const d = state.data;
    if (!canvas || !d?.liquidationMap?.times?.length) return;
    const setup = setupCanvas(canvas, 240);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const lm = d.liquidationMap;
    const dec = d.meta.decimals ?? 2;

    const profileW = 68;
    const axisW = 64;
    const pad = { l: 8, t: 14, b: 20 };
    const plotW = Math.max(100, w - pad.l - profileW - axisW);
    const plotH = Math.max(100, h - pad.t - pad.b);
    const cols = lm.times.length;
    const rows = lm.bins;
    const cellW = plotW / cols;
    const cellH = plotH / rows;

    // Color ramp: violet -> teal -> green -> yellow
    const heatColor = t => {
      if (t <= 0.04) return 'rgba(38, 12, 66, 0.15)';
      if (t < 0.35) return `rgba(58, 64, 150, ${(0.35 + t).toFixed(2)})`;
      if (t < 0.65) return `rgba(34, 160, 152, ${(0.55 + t * 0.4).toFixed(2)})`;
      if (t < 0.85) return `rgba(96, 204, 92, 0.9)`;
      return 'rgba(250, 228, 48, 0.96)';
    };

    for (let r = 0; r < rows; r++) {
      const y = pad.t + r * cellH;
      for (let c = 0; c < cols; c++) {
        const t = lm.intensityGrid[r * cols + c] || 0;
        if (t <= 0.02) continue;
        ctx.fillStyle = heatColor(t);
        ctx.fillRect(pad.l + c * cellW, y, Math.ceil(cellW), Math.ceil(cellH));
      }
    }

    // Price path overlay
    const yPrice = p => pad.t + ((lm.priceMax - p) / Math.max(1e-9, lm.priceMax - lm.priceMin)) * plotH;
    ctx.beginPath();
    lm.closes.forEach((p, c) => {
      const x = pad.l + (c + 0.5) * cellW;
      const y = yPrice(p);
      if (c === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Waiting liquidity right-edge profile
    const wp = lm.waitingProfile || [];
    const maxWait = Math.max(1, ...wp.map(x => x.longLiqUsd + x.shortLiqUsd));
    const profX = pad.l + plotW + 4;
    for (const item of wp) {
      const y = yPrice(item.price);
      const tot = item.longLiqUsd + item.shortLiqUsd;
      if (tot <= 0) continue;
      const bw = Math.min(profileW - 8, (tot / maxWait) * (profileW - 8));
      ctx.fillStyle = item.shortLiqUsd >= item.longLiqUsd ? '#3ecf8e' : '#f4566b';
      ctx.fillRect(profX, y - cellH / 2, bw, Math.max(2, cellH - 1));
    }

    // Price axis labels
    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';
    for (let i = 0; i <= 4; i++) {
      const p = lm.priceMin + (i / 4) * (lm.priceMax - lm.priceMin);
      ctx.fillText(fmtPx(p, dec), profX + profileW - 2, yPrice(p) + 3);
    }

    // Legend
    ctx.fillStyle = '#6ee7b7';
    ctx.fillText('■ Short Liq', pad.l + 4, pad.t + 10);
    ctx.fillStyle = '#fda4af';
    ctx.fillText('■ Long Liq', pad.l + 72, pad.t + 10);

    // Interactive hover crosshair & liquidation cluster readout
    if (state.liqHover.x !== null && state.liqHover.y !== null) {
      const hx = state.liqHover.x;
      const hy = state.liqHover.y;
      if (hy >= pad.t && hy <= pad.t + plotH && hx >= pad.l && hx <= profX + profileW) {
        const hoverP = lm.priceMax - ((hy - pad.t) / plotH) * (lm.priceMax - lm.priceMin);
        ctx.strokeStyle = 'rgba(226,232,240,0.38)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(pad.l, hy);
        ctx.lineTo(profX + profileW, hy);
        ctx.stroke();
        ctx.setLineDash([]);
        const nearest = wp.reduce((best, item) =>
          (!best || Math.abs(item.price - hoverP) < Math.abs(best.price - hoverP)) ? item : best, null);
        if (nearest && state.liqHover.clientX) {
          const sym = ccy(d.meta);
          showOfsTooltip(state.liqHover.clientX, state.liqHover.clientY, `
            <div style="color:#fcd34d;font-weight:700;">LIQ LEVEL ${sym}${fmtPx(nearest.price, dec)}</div>
            <div style="color:#6ee7b7;">Short Liq: ${fmtCompact(nearest.shortLiqUsd, sym)}</div>
            <div style="color:#fda4af;">Long Liq: ${fmtCompact(nearest.longLiqUsd, sym)}</div>
          `);
        }
      }
    }
  }

  // ── 11. VENUES / CROSS-MARKET COMPARISON ──
  function renderVenues() {
    const el = document.getElementById('ofs-venues-panel');
    const d = state.data;
    if (!el || !d?.venues) return;
    const sym = ccy(d.meta);
    const dec = d.meta.decimals ?? 2;
    el.innerHTML = `
      <div style="font-size:11px;color:#94a3b8;margin-bottom:6px;">Lead Venue: <strong style="color:#6ee7b7;">${d.venues.leaderVenue}</strong></div>
      <table class="data-table mono" style="width:100%;font-size:11px;border-collapse:collapse;">
        <thead><tr style="color:#94a3b8;border-bottom:1px solid rgba(148,163,184,0.16);"><th style="text-align:left;padding:4px;">Venue</th><th style="text-align:right;padding:4px;">Price</th><th style="text-align:right;padding:4px;">Bps</th><th style="text-align:right;padding:4px;">Share</th><th style="text-align:right;padding:4px;">Delta</th><th style="text-align:right;padding:4px;">Lag</th></tr></thead>
        <tbody>
          ${d.venues.rows.map(v => `
            <tr style="border-bottom:1px solid rgba(148,163,184,0.08);">
              <td style="padding:4px;"><strong>${v.venue}</strong></td>
              <td style="text-align:right;padding:4px;">${fmtPx(v.lastPrice, dec)}</td>
              <td style="text-align:right;padding:4px;">${v.bpsVsMedian >= 0 ? '+' : ''}${v.bpsVsMedian}</td>
              <td style="text-align:right;padding:4px;">${v.volumeSharePct}%</td>
              <td style="text-align:right;padding:4px;color:${v.delta1mUsd >= 0 ? '#6ee7b7' : '#fda4af'};">${fmtCompact(v.delta1mUsd, sym)}</td>
              <td style="text-align:right;padding:4px;">${v.lagMs}ms</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  // ── 12. 3D SURFACES INTERACTIVE RENDERER (PORT OF surface3d.ts) ──
  function drawSurface3D() {
    const canvas = document.getElementById('ofs-3d-canvas');
    const d = state.data;
    if (!canvas || !d?.surfaces3d) return;
    const surf = d.surfaces3d[state.surfaceKind] || d.surfaces3d.liquidity;
    if (!surf) return;
    const setup = setupCanvas(canvas, 340);
    if (!setup) return;
    const { ctx, w, h } = setup;

    const titleEl = document.getElementById('ofs-3d-title');
    if (titleEl) titleEl.textContent = `${surf.title} · ${surf.yTitle} × Time → ${surf.zTitle}`;

    ctx.fillStyle = 'rgba(8, 13, 25, 0.85)';
    ctx.fillRect(0, 0, w, h);

    const { cols, rows, values, minVal, maxVal, signed } = surf;
    if (cols < 2 || rows < 2) return;

    const yaw = state.cam3d.yaw;
    const pitch = state.cam3d.pitch;
    const dist = state.cam3d.distance;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);

    const project = (x, y, z) => {
      const rx = x * cy - z * sy;
      const rz = x * sy + z * cy;
      const ry = y * cp - rz * sp;
      const rz2 = y * sp + rz * cp + dist;
      const fov = Math.min(w, h) * 0.92;
      const scale = fov / Math.max(0.8, rz2);
      return {
        sx: w / 2 + rx * scale,
        sy: h * 0.56 - ry * scale,
        depth: rz2
      };
    };

    const normVal = v => {
      if (state.surfaceScale === 'sqrt') {
        const s = v >= 0 ? Math.sqrt(v) : -Math.sqrt(Math.abs(v));
        const m = Math.sqrt(Math.max(1, maxVal));
        return signed ? Math.max(-1, Math.min(1, s / m)) : Math.max(0, Math.min(1, s / m));
      }
      if (signed) return Math.max(-1, Math.min(1, v / Math.max(1, maxVal)));
      return Math.max(0, Math.min(1, (v - minVal) / Math.max(1e-9, maxVal - minVal)));
    };

    const quads = [];
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const coords = [[r, c], [r, c + 1], [r + 1, c + 1], [r + 1, c]];
        const pts = [];
        let zSum = 0;
        let vSum = 0;
        for (const [rr, cc] of coords) {
          const val = values[rr * cols + cc] || 0;
          const nv = normVal(val);
          const wx = (cc / (cols - 1) - 0.5) * 2.1;
          const wz = (rr / (rows - 1) - 0.5) * 2.1;
          const wy = (signed ? nv * 0.65 : nv * 1.1 - 0.35);
          pts.push(project(wx, wy, wz));
          zSum += pts[pts.length - 1].depth;
          vSum += nv;
        }
        quads.push({ pts, depth: zSum / 4, nv: vSum / 4 });
      }
    }

    // Painter's algorithm sort far-to-near
    quads.sort((a, b) => b.depth - a.depth);

    for (const q of quads) {
      let fill;
      if (signed) {
        const t = Math.min(1, Math.abs(q.nv));
        fill = q.nv >= 0
          ? `rgba(16, ${Math.round(140 + 75 * t)}, 129, ${(0.35 + 0.55 * t).toFixed(2)})`
          : `rgba(244, 63, ${Math.round(94 + 40 * t)}, ${(0.35 + 0.55 * t).toFixed(2)})`;
      } else {
        const t = Math.max(0, Math.min(1, q.nv));
        const r = Math.round(32 + 218 * Math.pow(t, 1.4));
        const g = Math.round(70 + 160 * t);
        const b = Math.round(165 - 110 * t);
        fill = `rgba(${r}, ${g}, ${b}, ${(0.45 + 0.5 * t).toFixed(2)})`;
      }

      ctx.beginPath();
      ctx.moveTo(q.pts[0].sx, q.pts[0].sy);
      ctx.lineTo(q.pts[1].sx, q.pts[1].sy);
      ctx.lineTo(q.pts[2].sx, q.pts[2].sy);
      ctx.lineTo(q.pts[3].sx, q.pts[3].sy);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }

    // Color Legend Bar (top-right)
    const legW = 96;
    const legX = w - legW - 14;
    const legY = 12;
    const grad = ctx.createLinearGradient(legX, 0, legX + legW, 0);
    if (signed) {
      grad.addColorStop(0, '#f4566b');
      grad.addColorStop(0.5, '#334155');
      grad.addColorStop(1, '#3ecf8e');
    } else {
      grad.addColorStop(0, 'rgb(32,70,165)');
      grad.addColorStop(0.5, 'rgb(141,150,110)');
      grad.addColorStop(1, 'rgb(250,230,55)');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(legX, legY, legW, 6);
    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';
    ctx.fillText(signed ? fmtCompact(minVal, '') : '0', legX, legY + 17);
    ctx.textAlign = 'right';
    ctx.fillText(fmtCompact(maxVal, ''), legX + legW, legY + 17);

    // Axes annotations
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';
    ctx.fillText(`X: Time (${fmtTime(surf.times[0])} → ${fmtTime(surf.times[surf.times.length - 1])})`, 12, h - 10);
    ctx.textAlign = 'right';
    ctx.fillText(`Y: ${surf.yLabels.slice(0, 3).join(' · ')} .. ${surf.yLabels[surf.yLabels.length - 1]}`, w - 12, h - 10);
  }

  function renderScreenerTable() {
    const tbody = document.getElementById('ofs-screener-tbody');
    if (!tbody) return;
    const rows = state.screenerRows.filter(item => {
      const isInd = item.currency === 'INR' || /^(NIFTY|BANKNIFTY|SENSEX|FINNIFTY|MIDCP|INDIAVIX|BANKEX|BSE)/.test(item.symbol);
      if (state.screenerFilter === 'india') return isInd;
      if (state.screenerFilter === 'global') return !isInd;
      return true;
    });

    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="muted" style="padding:10px 8px;">No assets match this market filter.</td></tr>';
      return;
    }

    tbody.innerHTML = rows.map(item => {
      const cls = item.flowBias === 'BULLISH' ? 'buy' : item.flowBias === 'BEARISH' ? 'sell' : 'hold';
      const dSign = item.tradeDeltaPct >= 0 ? '+' : '';
      const obiPct = (Number(item.bookImbalance || 0) * 100).toFixed(1);
      const sym = item.currency === 'INR' ? '₹' : '$';
      const oi = item.openInterestUsd ? fmtCompact(item.openInterestUsd, sym) : '--';
      const fr = item.fundingRatePct !== null ? `${Number(item.fundingRatePct).toFixed(4)}%` : (item.pcrOi ? `PCR ${item.pcrOi}` : '--');
      const activeRow = item.symbol === state.symbol ? 'background:rgba(56,189,248,0.12);' : '';
      return `<tr data-ofs-row="${item.symbol}" style="cursor:pointer;border-bottom:1px solid rgba(148,163,184,0.1);${activeRow}">
        <td style="padding:7px 8px;font-weight:700;">${item.currency === 'INR' ? '🇮🇳 ' : ''}${item.symbol}</td>
        <td style="padding:7px 8px;">${sym}${fmtPx(item.midPrice, 2)}</td>
        <td style="padding:7px 8px;"><span class="signal-tag ${cls}">${item.flowBias} (${item.flowConfidence}%)</span></td>
        <td style="padding:7px 8px;color:${Number(obiPct) >= 0 ? '#6ee7b7' : '#fda4af'};">${Number(obiPct) >= 0 ? '+' : ''}${obiPct}%</td>
        <td style="padding:7px 8px;">${dSign}${item.tradeDeltaPct}%</td>
        <td style="padding:7px 8px;">${fmtCompact(item.cvdUsd, sym)}</td>
        <td style="padding:7px 8px;">${oi}</td>
        <td style="padding:7px 8px;">${fr}</td>
        <td style="padding:7px 8px;color:#94a3b8;">${item.microstructureSignal || '--'}</td>
      </tr>`;
    }).join('');

    tbody.querySelectorAll('[data-ofs-row]').forEach(tr => {
      tr.addEventListener('click', () => {
        selectSymbol(tr.dataset.ofsRow);
      });
    });
  }

  function isPanelVisible(id) {
    const el = document.getElementById(id);
    return Boolean(el && el.offsetParent !== null);
  }

  function renderAllCharts() {
    if (!state.data) return;
    renderKpis(state.data);
    if (isPanelVisible('ofs-panel-footprint')) drawFootprintChart();
    if (isPanelVisible('ofs-panel-dom')) renderOrderBook();
    if (isPanelVisible('ofs-panel-tape')) renderTape();
    if (isPanelVisible('ofs-panel-depth')) drawMarketDepthChart();
    if (isPanelVisible('ofs-panel-obi')) drawObiChart();
    if (isPanelVisible('ofs-panel-cvd')) drawCvdChart();
    if (isPanelVisible('ofs-panel-volz')) drawVolumeZChart();
    if (isPanelVisible('ofs-panel-rv')) drawVolatilityChart();
    if (isPanelVisible('ofs-panel-oi')) drawOiChart();
    if (isPanelVisible('ofs-panel-liqmap')) drawLiquidationHeatmap();
    if (isPanelVisible('ofs-panel-venues')) renderVenues();
    if (isPanelVisible('ofs-panel-3d')) drawSurface3D();
    renderScreenerTable();
  }

  async function refreshData() {
    if (state.loading) {
      state.pendingRefresh = true;
      return;
    }
    state.loading = true;
    state.pendingRefresh = false;
    const srcEl = document.getElementById('ofs-source-pill');
    if (srcEl && !state.data) srcEl.textContent = 'SYNCING ORDER FLOW...';

    try {
      await loadCatalog();
      const reqSymbol = state.symbol;
      const reqTf = state.timeframe;
      const [termRes, scrRes] = await Promise.all([
        fetch(`/api/orderflow/terminal?symbol=${encodeURIComponent(reqSymbol)}&timeframe=${encodeURIComponent(reqTf)}`).then(r => r.ok ? r.json() : null),
        fetch(`/api/orderflow/screener?market=${encodeURIComponent(state.screenerFilter)}`).then(r => r.ok ? r.json() : null)
      ]);

      if (termRes?.terminal) {
        state.data = termRes.terminal;
      }
      if (Array.isArray(scrRes?.snapshots)) {
        state.screenerRows = scrRes.snapshots;
      }
      renderAllCharts();
    } catch (err) {
      if (srcEl) srcEl.textContent = `ERROR: ${err.message}`;
    } finally {
      state.loading = false;
      if (state.pendingRefresh) {
        state.pendingRefresh = false;
        void refreshData();
      }
    }
  }

  function selectSymbol(sym) {
    if (!sym) return;
    state.symbol = sym;
    state.fpView.offsetCols = 0;
    const sel = document.getElementById('ofs-symbol-select');
    if (sel) {
      if (!Array.from(sel.options).some(o => o.value === sym)) {
        const opt = document.createElement('option');
        opt.value = sym;
        opt.textContent = sym;
        sel.appendChild(opt);
      }
      sel.value = sym;
    }
    void refreshData();
  }

  function bindEvents() {
    document.getElementById('ofs-symbol-select')?.addEventListener('change', e => {
      selectSymbol(e.target.value);
    });

    document.getElementById('ofs-tf-select')?.addEventListener('change', e => {
      state.timeframe = e.target.value;
      state.fpView.offsetCols = 0;
      void refreshData();
    });

    document.getElementById('ofs-custom-go')?.addEventListener('click', () => {
      const val = document.getElementById('ofs-custom-symbol')?.value?.trim().toUpperCase();
      if (val) selectSymbol(val);
    });
    document.getElementById('ofs-custom-symbol')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        const val = e.target.value.trim().toUpperCase();
        if (val) selectSymbol(val);
      }
    });

    document.getElementById('btn-orderflow-reload')?.addEventListener('click', () => void refreshData());

    document.querySelectorAll('[data-ofs-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.preset = btn.dataset.ofsPreset;
        applyWorkspacePreset();
        requestAnimationFrame(renderAllCharts);
      });
    });

    document.querySelectorAll('[data-ofs-fpmode]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.fpMode = btn.dataset.ofsFpmode;
        document.querySelectorAll('[data-ofs-fpmode]').forEach(b => b.classList.toggle('active', b.dataset.ofsFpmode === state.fpMode));
        drawFootprintChart();
      });
    });

    document.querySelectorAll('[data-ofs-toggle]').forEach(chk => {
      chk.addEventListener('change', () => {
        state.toggles[chk.dataset.ofsToggle] = chk.checked;
        drawFootprintChart();
      });
    });

    document.querySelectorAll('[data-ofs-cvdmode]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.cvdMode = btn.dataset.ofsCvdmode;
        document.querySelectorAll('[data-ofs-cvdmode]').forEach(b => b.classList.toggle('active', b.dataset.ofsCvdmode === state.cvdMode));
        drawCvdChart();
      });
    });

    document.querySelectorAll('[data-ofs-tapefilter]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.tapeFilter = btn.dataset.ofsTapefilter;
        document.querySelectorAll('[data-ofs-tapefilter]').forEach(b => b.classList.toggle('active', b.dataset.ofsTapefilter === state.tapeFilter));
        renderTape();
      });
    });

    document.querySelectorAll('[data-ofs-surface]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.surfaceKind = btn.dataset.ofsSurface;
        document.querySelectorAll('[data-ofs-surface]').forEach(b => b.classList.toggle('active', b.dataset.ofsSurface === state.surfaceKind));
        drawSurface3D();
      });
    });

    document.querySelectorAll('[data-ofs-cam]').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = btn.dataset.ofsCam;
        if (p === 'orbit') { state.cam3d.yaw = -0.72; state.cam3d.pitch = 0.52; state.cam3d.distance = 3.9; }
        if (p === 'top') { state.cam3d.yaw = 0; state.cam3d.pitch = 1.48; state.cam3d.distance = 3.8; }
        if (p === 'front') { state.cam3d.yaw = 0; state.cam3d.pitch = 0.08; state.cam3d.distance = 4.0; }
        if (p === 'side') { state.cam3d.yaw = -Math.PI / 2; state.cam3d.pitch = 0.08; state.cam3d.distance = 4.0; }
        drawSurface3D();
      });
    });

    document.getElementById('ofs-3d-scale')?.addEventListener('click', e => {
      state.surfaceScale = state.surfaceScale === 'linear' ? 'sqrt' : 'linear';
      e.target.textContent = `Scale: ${state.surfaceScale === 'linear' ? 'Linear' : 'Sqrt'}`;
      drawSurface3D();
    });

    document.querySelectorAll('[data-ofs-mkt]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.screenerFilter = btn.dataset.ofsMkt;
        document.querySelectorAll('[data-ofs-mkt]').forEach(b => b.classList.toggle('active', b.dataset.ofsMkt === state.screenerFilter));
        void refreshData();
      });
    });

    // Footprint interactive pan / zoom / hover
    const fpCanvas = document.getElementById('ofs-footprint-canvas');
    if (fpCanvas) {
      fpCanvas.addEventListener('mousedown', e => {
        state.fpView.dragging = true;
        state.fpView.lastX = e.clientX;
        state.fpView.lastY = e.clientY;
      });
      window.addEventListener('mouseup', () => { state.fpView.dragging = false; });
      fpCanvas.addEventListener('mousemove', e => {
        const rect = fpCanvas.getBoundingClientRect();
        state.fpView.hoverX = e.clientX - rect.left;
        state.fpView.hoverY = e.clientY - rect.top;
        state.fpView.clientX = e.clientX;
        state.fpView.clientY = e.clientY;
        if (state.fpView.dragging) {
          const dx = e.clientX - state.fpView.lastX;
          state.fpView.lastX = e.clientX;
          state.fpView.offsetCols = Math.max(0, state.fpView.offsetCols + dx / 48);
        }
        drawFootprintChart();
      });
      fpCanvas.addEventListener('mouseleave', () => {
        state.fpView.hoverX = null;
        state.fpView.hoverY = null;
        hideOfsTooltip();
        drawFootprintChart();
      });
      fpCanvas.addEventListener('wheel', e => {
        e.preventDefault();
        if (e.altKey || e.shiftKey) {
          state.fpView.priceZoom = Math.max(0.5, Math.min(3.5, state.fpView.priceZoom * (e.deltaY < 0 ? 1.1 : 0.9)));
        } else {
          state.fpView.colZoom = Math.max(0.5, Math.min(2.2, state.fpView.colZoom * (e.deltaY < 0 ? 1.08 : 0.92)));
        }
        drawFootprintChart();
      }, { passive: false });
      fpCanvas.addEventListener('dblclick', () => {
        state.fpView.offsetCols = 0;
        state.fpView.priceZoom = 1;
        state.fpView.colZoom = 1;
        drawFootprintChart();
      });
    }

    // Market Depth & Liquidation Heatmap hover readouts
    const depthCanvas = document.getElementById('ofs-depth-canvas');
    if (depthCanvas) {
      depthCanvas.addEventListener('mousemove', e => {
        const rect = depthCanvas.getBoundingClientRect();
        state.depthHover = { x: e.clientX - rect.left, y: e.clientY - rect.top, clientX: e.clientX, clientY: e.clientY };
        drawMarketDepthChart();
      });
      depthCanvas.addEventListener('mouseleave', () => {
        state.depthHover = { x: null, y: null, clientX: 0, clientY: 0 };
        hideOfsTooltip();
        drawMarketDepthChart();
      });
    }

    const liqCanvas = document.getElementById('ofs-liqmap-canvas');
    if (liqCanvas) {
      liqCanvas.addEventListener('mousemove', e => {
        const rect = liqCanvas.getBoundingClientRect();
        state.liqHover = { x: e.clientX - rect.left, y: e.clientY - rect.top, clientX: e.clientX, clientY: e.clientY };
        drawLiquidationHeatmap();
      });
      liqCanvas.addEventListener('mouseleave', () => {
        state.liqHover = { x: null, y: null, clientX: 0, clientY: 0 };
        hideOfsTooltip();
        drawLiquidationHeatmap();
      });
    }

    // 3D Surface interactive orbit & zoom
    const s3dCanvas = document.getElementById('ofs-3d-canvas');
    if (s3dCanvas) {
      s3dCanvas.addEventListener('mousedown', e => {
        state.cam3d.dragging = true;
        state.cam3d.lastX = e.clientX;
        state.cam3d.lastY = e.clientY;
      });
      window.addEventListener('mouseup', () => { state.cam3d.dragging = false; });
      s3dCanvas.addEventListener('mousemove', e => {
        if (!state.cam3d.dragging) return;
        const dx = e.clientX - state.cam3d.lastX;
        const dy = e.clientY - state.cam3d.lastY;
        state.cam3d.lastX = e.clientX;
        state.cam3d.lastY = e.clientY;
        state.cam3d.yaw += dx * 0.009;
        state.cam3d.pitch = Math.max(0.04, Math.min(1.52, state.cam3d.pitch + dy * 0.008));
        drawSurface3D();
      });
      s3dCanvas.addEventListener('wheel', e => {
        e.preventDefault();
        state.cam3d.distance = Math.max(2.2, Math.min(7.5, state.cam3d.distance + e.deltaY * 0.003));
        drawSurface3D();
      }, { passive: false });
    }

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const pane = document.getElementById('view-orderflow');
        if (pane && pane.classList.contains('active')) renderAllCharts();
      }, 150);
    });
  }

  window.OrderFlowTerminal = {
    init(initialSymbol) {
      if (initialSymbol) state.symbol = initialSymbol;
      if (!state.initialized) {
        state.initialized = true;
        bindEvents();
        applyWorkspacePreset();
      }
      void refreshData();
    },
    refresh: refreshData,
    selectSymbol
  };
})();
