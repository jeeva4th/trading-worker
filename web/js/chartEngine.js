/*
 * ChartEngine — Lightweight Charts v5.4.0 terminal chart layer.
 *
 * Perf contract:
 * - History is loaded ONCE via setData (capped at MAX_HISTORY_BARS).
 * - Live ticks NEVER call setData; they go through the rAF TickCoalescer
 *   (buffered in a Map, flushed at most once per animation frame) and are
 *   applied with series.update() only.
 * - Oscillator (RSI/ADX/MACD) is a native v5 pane of the main chart
 *   (addPane), not a separate synced chart instance.
 * - FVG zones render as a canvas Series Primitive (zero DOM nodes);
 *   BSL/SSL/entry/SL/TP are PriceLines.
 * - One debounced ResizeObserver; render loop pauses when the document is
 *   hidden or the Trade workspace is inactive.
 */
(function () {
  'use strict';
  var MAX_HISTORY_BARS = 1500;
  var TOKENS = {
    canvas: '#0B0E11', panel: '#11151C', hover: '#181E29', border: '#1E2530',
    text: '#E6EDF3', secondary: '#848E9C', muted: '#5E6673',
    bull: '#0ECB81', bear: '#F6465D', accent: '#2962FF', warning: '#F0B90B'
  };

  function baseOptions() {
    return {
      layout: {
        background: { type: 'solid', color: TOKENS.canvas },
        textColor: TOKENS.secondary,
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
        panes: { separatorColor: TOKENS.border, separatorHoverColor: TOKENS.hover }
      },
      grid: {
        vertLines: { color: 'rgba(30,37,48,0.55)' },
        horzLines: { color: 'rgba(30,37,48,0.55)' }
      },
      rightPriceScale: { borderColor: TOKENS.border },
      timeScale: { borderColor: TOKENS.border, timeVisible: true, secondsVisible: false, barSpacing: 9, minBarSpacing: 2, rightOffset: 4 },
      crosshair: {
        mode: LightweightCharts.CrosshairMode.MagnetOHLC,
        vertLine: { color: TOKENS.muted, labelBackgroundColor: TOKENS.hover },
        horzLine: { color: TOKENS.muted, labelBackgroundColor: TOKENS.hover }
      }
    };
  }

  /* ---------------- rAF tick coalescer ---------------- */
  function TickCoalescer(isActive) {
    this.pending = new Map(); // key -> {value, apply}
    this.rafId = null;
    this.isActive = isActive || function () { return !document.hidden; };
    this.flushed = 0;
    this.coalesced = 0;
  }
  TickCoalescer.prototype.push = function (key, value, apply) {
    if (this.pending.has(key)) this.coalesced += 1;
    this.pending.set(key, { value: value, apply: apply });
    this.schedule();
  };
  TickCoalescer.prototype.schedule = function () {
    if (this.rafId !== null) return;
    var self = this;
    this.rafId = requestAnimationFrame(function () {
      self.rafId = null;
      self.flush();
    });
  };
  TickCoalescer.prototype.flush = function () {
    if (!this.isActive()) {
      // Paused (hidden tab / inactive workspace): keep only the latest tick
      // per key and retry next frame — no canvas redraws while hidden.
      if (this.pending.size) this.schedule();
      return;
    }
    var items = Array.from(this.pending.values());
    this.pending.clear();
    for (var i = 0; i < items.length; i++) {
      try { items[i].apply(items[i].value); this.flushed += 1; } catch (e) { /* tick apply is best-effort */ }
    }
  };
  TickCoalescer.prototype.destroy = function () {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.pending.clear();
  };

  /* ---------------- markers (v5 primitive) ---------------- */
  var markerPrimitives = new WeakMap();
  function setMarkers(series, markers) {
    if (!series) return;
    var existing = markerPrimitives.get(series);
    if (existing) {
      existing.setMarkers(markers);
    } else if (typeof LightweightCharts.createSeriesMarkers === 'function') {
      markerPrimitives.set(series, LightweightCharts.createSeriesMarkers(series, markers));
    }
  }

  /* ---------------- FVG zone primitive (canvas, zero DOM) ---------------- */
  function FvgZonePrimitive() {
    this._chart = null;
    this._series = null;
    this._zone = null; // {top, bottom, bullish}
    this._requestUpdate = null;
  }
  FvgZonePrimitive.prototype.attached = function (params) {
    this._chart = params.chart;
    this._series = params.series;
    this._requestUpdate = params.requestUpdate;
  };
  FvgZonePrimitive.prototype.detached = function () {
    this._chart = null; this._series = null; this._requestUpdate = null;
  };
  FvgZonePrimitive.prototype.setZone = function (zone) {
    this._zone = zone;
    if (this._requestUpdate) this._requestUpdate();
  };
  FvgZonePrimitive.prototype.paneViews = function () {
    var self = this;
    return [{
      zOrder: function () { return 'bottom'; },
      renderer: function () {
        return {
          draw: function (target) {
            if (!self._zone || !self._series) return;
            var yTop = self._series.priceToCoordinate(self._zone.top);
            var yBottom = self._series.priceToCoordinate(self._zone.bottom);
            if (yTop === null || yBottom === null) return;
            target.useBitmapCoordinateSpace(function (scope) {
              var ctx = scope.context;
              var y1 = Math.min(yTop, yBottom) * scope.verticalPixelRatio;
              var y2 = Math.max(yTop, yBottom) * scope.verticalPixelRatio;
              ctx.fillStyle = self._zone.bullish ? 'rgba(14,203,129,0.10)' : 'rgba(246,70,93,0.10)';
              ctx.fillRect(0, y1, scope.bitmapSize.width, Math.max(1, y2 - y1));
              ctx.strokeStyle = self._zone.bullish ? 'rgba(14,203,129,0.45)' : 'rgba(246,70,93,0.45)';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(0, y1); ctx.lineTo(scope.bitmapSize.width, y1);
              ctx.moveTo(0, y2); ctx.lineTo(scope.bitmapSize.width, y2);
              ctx.stroke();
            });
          }
        };
      }
    }];
  };

  /* ---------------- main terminal chart (candles + volume + oscillator pane) ---------------- */
  function createMainChart(el, opts) {
    opts = opts || {};
    var chart = LightweightCharts.createChart(el, Object.assign(baseOptions(), opts.chartOptions || {}));
    var noAutoscale = function () { return null; };
    var S = LightweightCharts;

    var candles = chart.addSeries(S.CandlestickSeries, {
      upColor: TOKENS.bull, downColor: TOKENS.bear,
      borderVisible: false, wickUpColor: TOKENS.bull, wickDownColor: TOKENS.bear
    }, 0);
    var volume = chart.addSeries(S.HistogramSeries, {
      priceFormat: { type: 'volume' }, priceScaleId: '',
      scaleMargins: { top: 0.86, bottom: 0 }
    }, 0);
    function line(color, width, style) {
      return chart.addSeries(S.LineSeries, {
        color: color, lineWidth: width || 1,
        lineStyle: style !== undefined ? style : S.LineStyle.Solid,
        priceLineVisible: false, lastValueVisible: false,
        autoscaleInfoProvider: noAutoscale, crosshairMarkerVisible: false
      }, 0);
    }
    var series = {
      candles: candles,
      volume: volume,
      emaFast: line(TOKENS.accent, 1),
      emaSlow: line(TOKENS.warning, 1),
      emaMacro: line(TOKENS.secondary, 2),
      vwap: line(TOKENS.warning, 2),
      vwapUpper: line('rgba(240,185,11,0.38)', 1, S.LineStyle.Dotted),
      vwapLower: line('rgba(240,185,11,0.38)', 1, S.LineStyle.Dotted),
      bbUpper: line('rgba(132,142,156,0.55)', 1, S.LineStyle.Dashed),
      bbMiddle: line('rgba(132,142,156,0.35)', 1),
      bbLower: line('rgba(132,142,156,0.55)', 1, S.LineStyle.Dashed),
      supertrend: line(TOKENS.bull, 2)
    };

    // Oscillator as native pane 1 — one chart, one time scale, no sync code.
    if (typeof chart.addPane === 'function') chart.addPane();
    var oscPane = 1;
    series.rsi = chart.addSeries(S.LineSeries, { color: TOKENS.accent, lineWidth: 1, priceLineVisible: false }, oscPane);
    series.adx = chart.addSeries(S.LineSeries, { color: TOKENS.warning, lineWidth: 1, priceLineVisible: false }, oscPane);
    series.macdLine = chart.addSeries(S.LineSeries, { color: TOKENS.accent, lineWidth: 1, visible: false, priceLineVisible: false }, oscPane);
    series.macdSignal = chart.addSeries(S.LineSeries, { color: TOKENS.warning, lineWidth: 1, visible: false, priceLineVisible: false }, oscPane);
    series.macdHist = chart.addSeries(S.HistogramSeries, { color: 'rgba(14,203,129,0.55)', visible: false, priceLineVisible: false }, oscPane);
    series.rsi.createPriceLine({ price: 70, color: 'rgba(246,70,93,0.35)', lineWidth: 1, lineStyle: S.LineStyle.Dashed });
    series.rsi.createPriceLine({ price: 30, color: 'rgba(14,203,129,0.35)', lineWidth: 1, lineStyle: S.LineStyle.Dashed });
    series.adx.createPriceLine({ price: 22, color: 'rgba(240,185,11,0.35)', lineWidth: 1, lineStyle: S.LineStyle.Dotted });
    try {
      var panes = chart.panes();
      if (panes && panes[0] && panes[1] && panes[0].setStretchFactor) {
        panes[0].setStretchFactor(3.2);
        panes[1].setStretchFactor(1);
      }
    } catch (e) { /* stretch factors are cosmetic */ }

    var fvg = new FvgZonePrimitive();
    try { candles.attachPrimitive(fvg); } catch (e) { fvg = null; }

    return { chart: chart, series: series, fvgZone: fvg };
  }

  /* ---------------- equity + drawdown (Quant workspace) ---------------- */
  function createEquityChart(el) {
    var chart = LightweightCharts.createChart(el, baseOptions());
    var S = LightweightCharts;
    var equity = chart.addSeries(S.AreaSeries, {
      topColor: 'rgba(41,98,255,0.28)', bottomColor: 'rgba(41,98,255,0.02)',
      lineColor: TOKENS.accent, lineWidth: 2
    }, 0);
    if (typeof chart.addPane === 'function') chart.addPane();
    var drawdown = chart.addSeries(S.HistogramSeries, {
      color: 'rgba(246,70,93,0.5)', priceFormat: { type: 'percent' }
    }, 1);
    try {
      var panes = chart.panes();
      if (panes && panes[0] && panes[1] && panes[0].setStretchFactor) {
        panes[0].setStretchFactor(2.4);
        panes[1].setStretchFactor(1);
      }
    } catch (e) { /* cosmetic */ }
    return { chart: chart, equity: equity, drawdown: drawdown };
  }

  /* ---------------- history / live data discipline ---------------- */
  function setHistory(series, bars) {
    if (!series || !bars) return 0;
    var capped = bars.length > MAX_HISTORY_BARS ? bars.slice(bars.length - MAX_HISTORY_BARS) : bars;
    series.setData(capped); // history load only — never on the tick path
    return capped.length;
  }
  function updateLive(series, bar) {
    if (!series || !bar || bar.time === undefined) return;
    try { series.update(bar); } catch (e) { /* out-of-order edge tick */ }
  }

  /* ---------------- single debounced ResizeObserver ---------------- */
  function observeResize(entries) {
    // entries: [{el, chart, fallbackHeight}]
    var timer = null;
    function applyAll() {
      entries.forEach(function (en) {
        if (!en.el || !en.chart) return;
        var w = en.el.clientWidth;
        var h = en.el.clientHeight || en.fallbackHeight || 400;
        if (w > 0) en.chart.applyOptions({ width: w, height: h });
      });
    }
    var ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(function () {
        if (timer) clearTimeout(timer);
        timer = setTimeout(applyAll, 50);
      });
      entries.forEach(function (en) { if (en.el) ro.observe(en.el); });
    }
    window.addEventListener('resize', function () {
      if (timer) clearTimeout(timer);
      timer = setTimeout(applyAll, 50);
    });
    return { applyAll: applyAll, destroy: function () { if (ro) ro.disconnect(); if (timer) clearTimeout(timer); } };
  }

  window.ChartEngine = {
    TOKENS: TOKENS,
    MAX_HISTORY_BARS: MAX_HISTORY_BARS,
    TickCoalescer: TickCoalescer,
    createMainChart: createMainChart,
    createEquityChart: createEquityChart,
    setHistory: setHistory,
    updateLive: updateLive,
    setMarkers: setMarkers,
    observeResize: observeResize,
    version: function () {
      return typeof LightweightCharts !== 'undefined' && LightweightCharts.version
        ? LightweightCharts.version() : 'unavailable';
    }
  };
})();
