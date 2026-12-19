import zlib from 'zlib';
import { Candle } from '../types';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function setPx(rgba: Uint8Array, w: number, h: number, x: number, y: number, r: number, g: number, b: number, a = 255) {
  const xi = Math.round(x);
  const yi = Math.round(y);
  if (xi < 0 || xi >= w || yi < 0 || yi >= h) return;
  const idx = (yi * w + xi) * 4;
  rgba[idx] = r;
  rgba[idx + 1] = g;
  rgba[idx + 2] = b;
  rgba[idx + 3] = a;
}

function fillRect(rgba: Uint8Array, w: number, h: number, x0: number, y0: number, rw: number, rh: number, r: number, g: number, b: number, a = 255) {
  const xStart = Math.max(0, Math.floor(x0));
  const xEnd = Math.min(w, Math.ceil(x0 + rw));
  const yStart = Math.max(0, Math.floor(y0));
  const yEnd = Math.min(h, Math.ceil(y0 + rh));
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      setPx(rgba, w, h, x, y, r, g, b, a);
    }
  }
}

function drawHLine(rgba: Uint8Array, w: number, h: number, y: number, x0: number, x1: number, r: number, g: number, b: number, dashed = false) {
  const yi = Math.round(y);
  if (yi < 0 || yi >= h) return;
  for (let x = Math.max(0, Math.floor(x0)); x < Math.min(w, Math.ceil(x1)); x++) {
    if (dashed && Math.floor(x / 6) % 2 === 1) continue;
    setPx(rgba, w, h, x, yi, r, g, b, 255);
  }
}

function drawLine(rgba: Uint8Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) {
  let ix0 = Math.round(x0);
  let iy0 = Math.round(y0);
  const ix1 = Math.round(x1);
  const iy1 = Math.round(y1);
  const dx = Math.abs(ix1 - ix0);
  const dy = -Math.abs(iy1 - iy0);
  const sx = ix0 < ix1 ? 1 : -1;
  const sy = iy0 < iy1 ? 1 : -1;
  let err = dx + dy;
  while (true) {
    setPx(rgba, w, h, ix0, iy0, r, g, b, 255);
    if (ix0 === ix1 && iy0 === iy1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; ix0 += sx; }
    if (e2 <= dx) { err += dx; iy0 += sy; }
  }
}

/**
 * Pure-TypeScript zero-dependency PNG chart renderer for mobile Telegram cards.
 * Renders last 60 candles + Entry, SL, TP, and optional FVG/Liquidity horizontal levels.
 */
export function renderCandlesSnapshotPng(params: {
  candles: Candle[];
  entryPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  width?: number;
  height?: number;
}): Buffer {
  const width = params.width ?? 760;
  const height = params.height ?? 400;
  const rgba = new Uint8Array(width * height * 4);

  // Fill background #0B0E11
  fillRect(rgba, width, height, 0, 0, width, height, 11, 14, 17);

  // Subtle grid #161B22
  for (let gx = 80; gx < width; gx += 120) {
    fillRect(rgba, width, height, gx, 0, 1, height, 22, 27, 34);
  }
  for (let gy = 50; gy < height; gy += 70) {
    drawHLine(rgba, width, height, gy, 0, width, 22, 27, 34);
  }

  const slice = (params.candles || []).slice(-60);
  if (slice.length === 0) {
    return encodeRgbaPng(width, height, rgba);
  }

  const prices: number[] = [];
  for (const c of slice) {
    prices.push(c.high, c.low);
  }
  if (params.entryPrice && params.entryPrice > 0) prices.push(params.entryPrice);
  if (params.stopLoss && params.stopLoss > 0) prices.push(params.stopLoss);
  if (params.takeProfit && params.takeProfit > 0) prices.push(params.takeProfit);

  const minP = Math.min(...prices);
  const maxP = Math.max(...prices);
  const span = Math.max(1e-9, maxP - minP);
  const padTop = 24;
  const padBot = 24;
  const padLeft = 16;
  const padRight = 16;
  const plotH = height - padTop - padBot;
  const plotW = width - padLeft - padRight;

  const toY = (p: number) => padTop + plotH - ((p - minP) / span) * plotH;
  const stepX = plotW / slice.length;
  const bodyW = Math.max(3, Math.floor(stepX * 0.65));

  for (let i = 0; i < slice.length; i++) {
    const c = slice[i];
    const cx = padLeft + i * stepX + stepX / 2;
    const isBull = c.close >= c.open;
    const [r, g, b] = isBull ? [14, 203, 129] : [246, 70, 93];

    // Wick
    const yHi = toY(c.high);
    const yLo = toY(c.low);
    fillRect(rgba, width, height, cx, yHi, 1, Math.max(1, yLo - yHi), r, g, b);

    // Body
    const yOpen = toY(c.open);
    const yClose = toY(c.close);
    const yTop = Math.min(yOpen, yClose);
    const bH = Math.max(2, Math.abs(yClose - yOpen));
    fillRect(rgba, width, height, cx - bodyW / 2, yTop, bodyW, bH, r, g, b);
  }

  // Horizontal Entry (#2962FF), SL (#F6465D), TP (#0ECB81)
  if (params.entryPrice && params.entryPrice > 0) {
    drawHLine(rgba, width, height, toY(params.entryPrice), padLeft, width - padRight, 41, 98, 255, false);
  }
  if (params.stopLoss && params.stopLoss > 0) {
    drawHLine(rgba, width, height, toY(params.stopLoss), padLeft, width - padRight, 246, 70, 93, true);
  }
  if (params.takeProfit && params.takeProfit > 0) {
    drawHLine(rgba, width, height, toY(params.takeProfit), padLeft, width - padRight, 14, 203, 129, true);
  }

  return encodeRgbaPng(width, height, rgba);
}

/**
 * Pure-TS PNG equity curve renderer for backtest results.
 */
export function renderEquityCurvePng(curve: Array<{ timestamp: number; equity: number }>, width = 760, height = 320): Buffer {
  const rgba = new Uint8Array(width * height * 4);
  fillRect(rgba, width, height, 0, 0, width, height, 11, 14, 17);
  if (!curve || curve.length < 2) return encodeRgbaPng(width, height, rgba);

  const vals = curve.map(p => p.equity);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(1e-6, maxV - minV);
  const pad = 24;
  const plotW = width - pad * 2;
  const plotH = height - pad * 2;

  for (let i = 1; i < curve.length; i++) {
    const x0 = pad + ((i - 1) / (curve.length - 1)) * plotW;
    const x1 = pad + (i / (curve.length - 1)) * plotW;
    const y0 = pad + plotH - ((curve[i - 1].equity - minV) / span) * plotH;
    const y1 = pad + plotH - ((curve[i].equity - minV) / span) * plotH;
    drawLine(rgba, width, height, x0, y0, x1, y1, 14, 203, 129);
  }
  return encodeRgbaPng(width, height, rgba);
}
