/**
 * AetherQuant 60 FPS Chart Engine (TradingView Lightweight Charts v5)
 * - Uses native v5 addSeries(CandlestickSeries, ...) & multi-pane HistogramSeries
 * - Never calls setData() on live ticks: buffers ticks in a Map and flushes via requestAnimationFrame -> series.update()
 * - Offloads EMA/VWAP calculation to /js/indicatorWorker.js
 * - Pauses rendering when tab/workspace is hidden
 */
export class ProChartEngine {
  constructor(containerEl, options = {}) {
    this.container = containerEl;
    this.onNeedMoreHistory = options.onNeedMoreHistory || null;
    this.onCrosshairMove = options.onCrosshairMove || null;
    this.chart = null;
    this.candleSeries = null;
    this.volumeSeries = null;
    this.ema9Series = null;
    this.ema20Series = null;
    this.vwapSeries = null;
    this.priceLines = [];
    this.armedZoneLines = [];
    this.pendingTicks = new Map();
    this.rafId = null;
    this.paused = false;
    this.precision = 2;
    this.tickSize = 0.01;
    this.lastLoadedCount = 0;
    this.historyRequested = false;
    this.worker = null;
    this.workerSeq = 0;
    this.resizeObserver = null;
    this.resizeTimer = null;
    this.bars = [];

    this.initChart();
    this.initWorker();
    this.bindLifecycle();
  }

  initChart() {
    if (!this.container || typeof window.LightweightCharts === 'undefined') return;
    const LW = window.LightweightCharts;
    const rect = this.container.getBoundingClientRect();

    this.chart = LW.createChart(this.container, {
      width: Math.max(300, Math.floor(rect.width || 800)),
      height: Math.max(260, Math.floor(rect.height || 520)),
      layout: {
        background: { type: LW.ColorType.Solid, color: '#0B0E11' },
        textColor: '#848E9C',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11
      },
      grid: {
        vertLines: { color: '#161B22' },
        horzLines: { color: '#161B22' }
      },
      crosshair: {
        mode: LW.CrosshairMode.MagnetOHLC ?? LW.CrosshairMode.Normal,
        vertLine: { color: '#2962FF', width: 1, style: 2, labelBackgroundColor: '#2962FF' },
        horzLine: { color: '#2962FF', width: 1, style: 2, labelBackgroundColor: '#2962FF' }
      },
      rightPriceScale: {
        borderColor: '#1E2530',
        scaleMargins: { top: 0.08, bottom: 0.12 }
      },
      timeScale: {
        borderColor: '#1E2530',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6
      }
    });

    // LW v5 unified addSeries API
    this.candleSeries = this.chart.addSeries(LW.CandlestickSeries, {
      upColor: '#0ECB81',
      downColor: '#F6465D',
      borderVisible: false,
      wickUpColor: '#0ECB81',
      wickDownColor: '#F6465D',
      priceFormat: { type: 'price', precision: this.precision, minMove: this.tickSize }
    });

    this.ema9Series = this.chart.addSeries(LW.LineSeries, {
      color: '#2962FF',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false
    });

    this.ema20Series = this.chart.addSeries(LW.LineSeries, {
      color: '#F0B90B',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false
    });

    this.vwapSeries = this.chart.addSeries(LW.LineSeries, {
      color: '#848E9C',
      lineWidth: 1,
      lineStyle: 2,
      priceLineVisible: false,
      lastValueVisible: true
    });

    // Native multi-pane (Pane 1 = Volume)
    const volPaneIndex = typeof this.chart.addPane === 'function' ? 1 : 0;
    this.volumeSeries = this.chart.addSeries(
      LW.HistogramSeries,
      {
        priceFormat: { type: 'volume' },
        priceScaleId: volPaneIndex === 1 ? 'right' : 'vol_overlay'
      },
      volPaneIndex
    );

    if (volPaneIndex === 1 && typeof this.chart.panes === 'function') {
      const panes = this.chart.panes();
      if (panes[1] && typeof panes[1].setHeight === 'function') {
        panes[1].setHeight(90);
      }
    }

    this.chart.timeScale().subscribeVisibleLogicalRangeChange(range => {
      if (!range || this.historyRequested || !this.onNeedMoreHistory) return;
      if (range.from < 10 && this.bars.length > 0) {
        this.historyRequested = true;
        Promise.resolve(this.onNeedMoreHistory(this.bars[0].time)).finally(() => {
          setTimeout(() => { this.historyRequested = false; }, 1500);
        });
      }
    });

    if (this.onCrosshairMove) {
      this.chart.subscribeCrosshairMove(param => {
        if (!param || !param.time) return;
        const bar = param.seriesData?.get(this.candleSeries);
        if (bar) this.onCrosshairMove(bar);
      });
    }
  }

  initWorker() {
    try {
      this.worker = new Worker('/js/indicatorWorker.js');
      this.worker.onmessage = e => {
        const { id, ema9, ema20, vwap } = e.data || {};
        if (id !== this.workerSeq || !this.chart) return;
        if (this.ema9Series) this.ema9Series.setData(ema9 || []);
        if (this.ema20Series) this.ema20Series.setData(ema20 || []);
        if (this.vwapSeries) this.vwapSeries.setData(vwap || []);
      };
    } catch {
      this.worker = null;
    }
  }

  bindLifecycle() {
    if (typeof ResizeObserver !== 'undefined' && this.container) {
      this.resizeObserver = new ResizeObserver(entries => {
        if (!this.chart || this.paused) return;
        const entry = entries[0];
        if (!entry) return;
        const w = Math.floor(entry.contentRect.width);
        const h = Math.floor(entry.contentRect.height);
        if (w <= 0 || h <= 0) return;
        clearTimeout(this.resizeTimer);
        this.resizeTimer = setTimeout(() => {
          this.chart?.applyOptions({ width: w, height: h });
        }, 40);
      });
      this.resizeObserver.observe(this.container);
    }

    this._onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        this.setPaused(true);
      } else {
        this.setPaused(false);
      }
    };
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    if (!this.paused && this.pendingTicks.size > 0) {
      this.scheduleFlush();
    }
  }

  setPrecision(precision = 2, tickSize = 0.01) {
    this.precision = Math.max(0, Math.min(8, Number(precision) || 2));
    this.tickSize = tickSize > 0 ? tickSize : Math.pow(10, -this.precision);
    this.candleSeries?.applyOptions({
      priceFormat: { type: 'price', precision: this.precision, minMove: this.tickSize }
    });
  }

  normalizeBar(raw) {
    const rawT = raw.timeSec ?? raw.time ?? raw.timestamp ?? 0;
    const time = rawT > 10_000_000_000 ? Math.floor(rawT / 1000) : Math.floor(rawT);
    return {
      time,
      open: Number(raw.open),
      high: Number(raw.high),
      low: Number(raw.low),
      close: Number(raw.close),
      volume: Number(raw.volume || 0)
    };
  }

  /**
   * Loads initial historical candles (capped at 1,500 bars). Never called on live ticks.
   */
  setHistoricalCandles(rawCandles, instrument) {
    if (!this.candleSeries || !Array.isArray(rawCandles)) return;
    if (instrument) {
      this.setPrecision(instrument.pricePrecision, instrument.tickSize);
    }
    const capped = rawCandles.slice(-1500).map(c => this.normalizeBar(c)).filter(b => b.time > 0 && Number.isFinite(b.close));
    capped.sort((a, b) => a.time - b.time);

    // Deduplicate monotonic bars
    const dedup = [];
    for (const b of capped) {
      if (dedup.length > 0 && dedup[dedup.length - 1].time === b.time) {
        dedup[dedup.length - 1] = b;
      } else {
        dedup.push(b);
      }
    }
    this.pendingTicks.clear();
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.bars = dedup;
    this.candleSeries.setData(dedup);
    this.volumeSeries?.setData(
      dedup.map(b => ({
        time: b.time,
        value: b.volume,
        color: b.close >= b.open ? 'rgba(14, 203, 129, 0.35)' : 'rgba(246, 70, 93, 0.35)'
      }))
    );

    this.workerSeq += 1;
    if (this.worker) {
      this.worker.postMessage({ id: this.workerSeq, candles: dedup });
    }
  }

  /**
   * Buffers incoming WebSocket/SSE bar updates and flushes at <= 60 FPS via rAF using series.update().
   */
  queueTickUpdate(rawBar) {
    if (!rawBar || !this.candleSeries) return;
    const bar = this.normalizeBar(rawBar);
    if (!(bar.time > 0) || !Number.isFinite(bar.close)) return;
    this.pendingTicks.set(bar.time, bar);
    if (!this.paused) {
      this.scheduleFlush();
    }
  }

  scheduleFlush() {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      if (this.paused || this.pendingTicks.size === 0 || !this.candleSeries) return;
      const entries = Array.from(this.pendingTicks.values()).sort((a, b) => a.time - b.time);
      this.pendingTicks.clear();
      for (const bar of entries) {
        const lastBarTime = this.bars.length > 0 ? this.bars[this.bars.length - 1].time : 0;
        if (bar.time < lastBarTime) continue;
        try {
          this.candleSeries.update(bar);
          this.volumeSeries?.update({
            time: bar.time,
            value: bar.volume,
            color: bar.close >= bar.open ? 'rgba(14, 203, 129, 0.35)' : 'rgba(246, 70, 93, 0.35)'
          });
          if (this.bars.length > 0 && this.bars[this.bars.length - 1].time === bar.time) {
            this.bars[this.bars.length - 1] = bar;
          } else {
            this.bars.push(bar);
          }
        } catch {
          // Guard against out-of-order cross-symbol ticks during rapid switching
        }
      }
    });
  }

  resize() {
    if (!this.chart || !this.container) return;
    const rect = this.container.getBoundingClientRect();
    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    if (w > 0 && h > 0) {
      this.chart.applyOptions({ width: w, height: h });
    }
  }

  setStructurePriceLines(levels = []) {
    if (!this.candleSeries) return;
    for (const line of this.priceLines) {
      try { this.candleSeries.removePriceLine(line); } catch {}
    }
    this.priceLines = [];
    for (const lv of levels) {
      if (!lv || !Number.isFinite(lv.price) || lv.price <= 0) continue;
      const line = this.candleSeries.createPriceLine({
        price: lv.price,
        color: lv.color || '#848E9C',
        lineWidth: lv.lineWidth || 1,
        lineStyle: lv.lineStyle ?? 2,
        axisLabelVisible: true,
        title: lv.title || ''
      });
      this.priceLines.push(line);
    }
  }

  setArmedZones(zones = []) {
    if (!this.candleSeries) return;
    for (const line of this.armedZoneLines) {
      try { this.candleSeries.removePriceLine(line); } catch {}
    }
    this.armedZoneLines = [];
    for (const z of zones) {
      const plan = z?.order?.plan;
      if (!plan) continue;
      const isLong = plan.direction === 'LONG';
      const specs = [
        { price: plan.limitPrice, color: isLong ? '#0ECB81' : '#F6465D', style: 0, width: 2, title: `LIMIT ${z.grade || ''} ${plan.direction}` },
        { price: plan.invalidation, color: '#F0B90B', style: 2, width: 1, title: `INV (${z.order.barsWaited}/${plan.expiryBars}b)` },
        { price: plan.stopLoss, color: '#F6465D', style: 3, width: 1, title: 'SL' },
        { price: plan.takeProfit, color: '#2962FF', style: 3, width: 1, title: `TP ${Number(plan.riskRewardRatio || 0).toFixed(1)}R` }
      ];
      for (const s of specs) {
        if (!Number.isFinite(s.price) || s.price <= 0) continue;
        this.armedZoneLines.push(this.candleSeries.createPriceLine({
          price: s.price,
          color: s.color,
          lineWidth: s.width,
          lineStyle: s.style,
          axisLabelVisible: true,
          title: s.title
        }));
      }
    }
  }

  destroy() {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    clearTimeout(this.resizeTimer);
    this.resizeObserver?.disconnect();
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.worker?.terminate();
    this.chart?.remove();
    this.chart = null;
  }
}
