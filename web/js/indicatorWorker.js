/*
 * Indicator Web Worker — EMA / session VWAP / RSI / volume profile (POC, VAH, VAL)
 * computed off the main thread. Input:  {id, candles:[{time,open,high,low,close,volume}]}
 * Output: {id, emaFast, emaSlow, vwap, rsi, profile:{poc,vah,val}, ms}
 * Series points are {time, value} aligned to candle times.
 */
'use strict';

function emaSeries(values, period) {
  var k = 2 / (period + 1);
  var out = new Array(values.length).fill(null);
  var prev = null;
  for (var i = 0; i < values.length; i++) {
    prev = prev === null ? values[i] : values[i] * k + prev * (1 - k);
    if (i >= period - 1) out[i] = prev;
  }
  return out;
}

function rsiSeries(closes, period) {
  var out = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  var gain = 0, loss = 0;
  for (var i = 1; i <= period; i++) {
    var d = closes[i] - closes[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  gain /= period; loss /= period;
  out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (var j = period + 1; j < closes.length; j++) {
    var dd = closes[j] - closes[j - 1];
    gain = (gain * (period - 1) + Math.max(dd, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-dd, 0)) / period;
    out[j] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

function sessionVwap(candles) {
  // UTC-day anchored VWAP on typical price.
  var out = new Array(candles.length).fill(null);
  var day = null, pv = 0, vol = 0;
  for (var i = 0; i < candles.length; i++) {
    var c = candles[i];
    var d = Math.floor(c.time / 86400);
    if (d !== day) { day = d; pv = 0; vol = 0; }
    var tp = (c.high + c.low + c.close) / 3;
    pv += tp * (c.volume || 0);
    vol += c.volume || 0;
    out[i] = vol > 0 ? pv / vol : tp;
  }
  return out;
}

function volumeProfile(candles, rows) {
  rows = rows || 48;
  if (!candles.length) return null;
  var min = Infinity, max = -Infinity, total = 0;
  candles.forEach(function (c) {
    if (c.low < min) min = c.low;
    if (c.high > max) max = c.high;
    total += c.volume || 0;
  });
  if (!(max > min) || total <= 0) return null;
  var step = (max - min) / rows;
  var buckets = new Array(rows).fill(0);
  candles.forEach(function (c) {
    var tp = (c.high + c.low + c.close) / 3;
    var idx = Math.min(rows - 1, Math.max(0, Math.floor((tp - min) / step)));
    buckets[idx] += c.volume || 0;
  });
  var pocIdx = 0;
  buckets.forEach(function (v, i) { if (v > buckets[pocIdx]) pocIdx = i; });
  // Expand from POC until 70% of volume is inside the value area.
  var lo = pocIdx, hi = pocIdx, inside = buckets[pocIdx];
  while (inside < total * 0.7 && (lo > 0 || hi < rows - 1)) {
    var below = lo > 0 ? buckets[lo - 1] : -1;
    var above = hi < rows - 1 ? buckets[hi + 1] : -1;
    if (above >= below) { hi += 1; inside += buckets[hi]; }
    else { lo -= 1; inside += buckets[lo]; }
  }
  return {
    poc: min + (pocIdx + 0.5) * step,
    vah: min + (hi + 1) * step,
    val: min + lo * step
  };
}

self.onmessage = function (ev) {
  var started = Date.now();
  var data = ev.data || {};
  var candles = data.candles || [];
  var closes = candles.map(function (c) { return c.close; });
  function points(values) {
    var out = [];
    for (var i = 0; i < values.length; i++) {
      if (values[i] !== null && Number.isFinite(values[i])) out.push({ time: candles[i].time, value: values[i] });
    }
    return out;
  }
  self.postMessage({
    id: data.id,
    emaFast: points(emaSeries(closes, data.fastPeriod || 9)),
    emaSlow: points(emaSeries(closes, data.slowPeriod || 21)),
    vwap: points(sessionVwap(candles)),
    rsi: points(rsiSeries(closes, data.rsiPeriod || 14)),
    profile: volumeProfile(candles),
    ms: Date.now() - started
  });
};
