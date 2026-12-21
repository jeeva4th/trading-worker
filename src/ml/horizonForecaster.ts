import { Candle } from '../types';

export interface HorizonBand {
  horizonBars: number;
  p10: number;
  p50: number;
  p90: number;
  expectedReturnPct: number;
  bullishProbability: number;
}

export interface MultiHorizonForecast {
  lastClose: number;
  ewmaVolPerBarPct: number;
  driftPerBarPct: number;
  horizons: HorizonBand[];
}

function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const prob = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - prob : prob;
}

/**
 * TimesFM-inspired zero-shot multi-horizon quantile cone forecaster.
 */
export function forecastPriceHorizons(
  candles: Candle[],
  horizons: number[] = [4, 8, 16]
): MultiHorizonForecast {
  const closed = candles.length > 2 ? candles.slice(0, -1) : candles;
  if (closed.length < 10) {
    const last = closed[closed.length - 1]?.close || 0;
    return {
      lastClose: last,
      ewmaVolPerBarPct: 0,
      driftPerBarPct: 0,
      horizons: horizons.map(h => ({
        horizonBars: h,
        p10: last,
        p50: last,
        p90: last,
        expectedReturnPct: 0,
        bullishProbability: 0.5
      }))
    };
  }

  const logRets: number[] = [];
  for (let i = 1; i < closed.length; i++) {
    const prev = Math.max(closed[i - 1].close, 1e-9);
    const curr = Math.max(closed[i].close, 1e-9);
    logRets.push(Math.log(curr / prev));
  }

  const recent = logRets.slice(-64);
  const lambda = 0.94;
  let ewmaVar = 0;
  let ewmaMean = 0;
  let weightSum = 0;

  for (let i = 0; i < recent.length; i++) {
    const w = Math.pow(lambda, recent.length - 1 - i);
    ewmaMean += w * recent[i];
    weightSum += w;
  }
  ewmaMean /= weightSum || 1;

  for (let i = 0; i < recent.length; i++) {
    const w = Math.pow(lambda, recent.length - 1 - i);
    ewmaVar += w * Math.pow(recent[i] - ewmaMean, 2);
  }
  ewmaVar /= weightSum || 1;

  const sigma = Math.sqrt(Math.max(ewmaVar, 1e-10));
  const lastClose = closed[closed.length - 1].close;
  const z80 = 1.28155;

  const bands: HorizonBand[] = horizons.map(h => {
    const muH = ewmaMean * h;
    const sigmaH = sigma * Math.sqrt(h);
    const p50 = lastClose * Math.exp(muH);
    const p10 = lastClose * Math.exp(muH - z80 * sigmaH);
    const p90 = lastClose * Math.exp(muH + z80 * sigmaH);
    const bullProb = normalCdf(muH / Math.max(sigmaH, 1e-9));

    return {
      horizonBars: h,
      p10: Number(p10.toFixed(4)),
      p50: Number(p50.toFixed(4)),
      p90: Number(p90.toFixed(4)),
      expectedReturnPct: Number(((Math.exp(muH) - 1) * 100).toFixed(3)),
      bullishProbability: Number(bullProb.toFixed(3))
    };
  });

  return {
    lastClose: Number(lastClose.toFixed(4)),
    ewmaVolPerBarPct: Number((sigma * 100).toFixed(3)),
    driftPerBarPct: Number((ewmaMean * 100).toFixed(4)),
    horizons: bands
  };
}
