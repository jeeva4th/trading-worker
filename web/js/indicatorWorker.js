// Off-thread incremental indicator calculator for 60 FPS chart rendering
self.onmessage = function (e) {
  const { id, candles } = e.data || {};
  if (!Array.isArray(candles) || candles.length === 0) {
    self.postMessage({ id, ema9: [], ema20: [], vwap: [] });
    return;
  }

  const ema9 = [];
  const ema20 = [];
  const vwap = [];

  const k9 = 2 / (9 + 1);
  const k20 = 2 / (20 + 1);
  let e9 = candles[0].close;
  let e20 = candles[0].close;
  let cumPv = 0;
  let cumVol = 0;
  let currentDay = '';

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const t = c.time;
    e9 = i === 0 ? c.close : c.close * k9 + e9 * (1 - k9);
    e20 = i === 0 ? c.close : c.close * k20 + e20 * (1 - k20);

    const dayKey = new Date(t * 1000).toISOString().slice(0, 10);
    if (dayKey !== currentDay) {
      currentDay = dayKey;
      cumPv = 0;
      cumVol = 0;
    }
    const typical = (c.high + c.low + c.close) / 3;
    const vol = Math.max(0, c.volume || 0);
    cumPv += typical * vol;
    cumVol += vol;
    const vw = cumVol > 0 ? cumPv / cumVol : typical;

    ema9.push({ time: t, value: e9 });
    ema20.push({ time: t, value: e20 });
    vwap.push({ time: t, value: vw });
  }

  self.postMessage({ id, ema9, ema20, vwap });
};
