/**
 * Setup grading — the A+ gate.
 *
 * Pure, deterministic, no I/O, no network, no clock reads: every fact the
 * grader uses (including "now") arrives in the input, so the same input
 * always produces the same grade. Paper-trading by default and live
 * execution are coordinator concerns; this module only grades evidence and
 * reports whether a setup may open and at what relative size. It makes no
 * profit claim: a grade is a statement about evidence completeness, not
 * about future returns.
 *
 * Six independent pillars, each pass/fail on explicit evidence:
 *   location          price at a real zone (VWAP / volume profile / FVG /
 *                     order block / S-R), not chasing an extended move
 *   htfBias           higher-timeframe / regime bias agrees with direction
 *   trigger           a strong trigger fired (sweep+displacement, BOS,
 *                     CHoCH, engulfing) — a sweep alone is not a trigger
 *   orderFlow         fresh order-flow confirmation (CVD, absorption,
 *                     big trades, OI); stale/missing flow never confirms
 *   sessionVolatility prime session window, sane ATR percentile, and no
 *                     high-impact news blackout
 *   rrCost            gross R:R >= minimum and round-trip cost is a small
 *                     fraction of the stop (aligned with entryValidation)
 *
 * Grades: A+ = 6/6, A = 5/6, B = 4/6, C = <=3/6. Only A+/A may open (in
 * the default 'a-and-aplus' mode). B/C are shadow-only: track them, do
 * not open them. Size multiplier by grade (A+ 1.0, A 0.5, B/C 0) is then
 * scaled by a volatility multiplier in [0.5, 1.0], so the final
 * multiplier can never exceed the grade cap.
 *
 * Missing data never counts as confirmation: every pillar fails closed
 * with an explicit reason when its evidence is absent, stale, or invalid.
 * The one documented exception is the news calendar: when it is
 * unavailable (null/undefined) the session pillar is decided on
 * session + volatility alone and carries the reason
 * 'news calendar unavailable' so nobody mistakes that for a checked
 * calendar.
 *
 * Coordinator contract: populate {@link GradeSetupInput} from confluence
 * diagnostics / regime / order-flow snapshot, pass `now` explicitly, then
 * honour BOTH `canOpen` and `sizeMultiplier` (never size from the
 * multiplier alone — in 'aplus-only' mode an A setup still reports 0.5
 * but `canOpen` is false).
 */

/** Trade direction. BUY/SELL (signal vocabulary) normalize to LONG/SHORT. */
export type TradeDirection = 'LONG' | 'SHORT' | 'BUY' | 'SELL';
export type NormalizedDirection = 'LONG' | 'SHORT';

export type PillarName =
  | 'location'
  | 'htfBias'
  | 'trigger'
  | 'orderFlow'
  | 'sessionVolatility'
  | 'rrCost';

export const PILLAR_NAMES: readonly PillarName[] = [
  'location',
  'htfBias',
  'trigger',
  'orderFlow',
  'sessionVolatility',
  'rrCost'
];

export interface PillarResult {
  name: PillarName;
  pass: boolean;
  /** 0-100 deterministic evidence score for display/sorting; pass is binary. */
  score: number;
  reasons: string[];
}

export type SetupGrade = 'A+' | 'A' | 'B' | 'C';

/**
 * - 'a-and-aplus' (default): A+ and A may open; B/C shadow-only.
 * - 'aplus-only': only 6/6 may open; A is shadow-only too.
 * - 'off': grading is advisory only — `canOpen` is always true and
 *   `shadowOnly` always false, BUT `sizeMultiplier` still follows the
 *   grade (B/C = 0). That is a deliberate guard: a coordinator that
 *   wires `sizeMultiplier` into sizing without checking the mode still
 *   cannot size a B/C setup. A coordinator that truly wants grading off
 *   must ignore both fields, not just `canOpen`.
 */
export type GradeMode = 'aplus-only' | 'a-and-aplus' | 'off';

/** A prime-session window in local wall-clock time, [start, end). */
export interface SessionWindow {
  /** IANA timezone, e.g. 'Asia/Kolkata' or 'UTC'. */
  timezone: string;
  /** 'HH:MM' local, inclusive. */
  start: string;
  /** 'HH:MM' local, exclusive. Same-day windows only (end > start). */
  end: string;
  /** ISO weekdays 1=Mon..7=Sun; omitted = every day. */
  days?: number[];
  label?: string;
}

export interface GradeConfig {
  gradeMode: GradeMode;
  /** Location passes at or within this distance (ATR) of the nearest zone. */
  locationMaxDistanceAtr: number;
  /** Extension (ATR from mean/VWAP) beyond this is chasing: location fails. */
  locationChaseAtr: number;
  /** Order-flow evidence older than this (ms) is stale and fails. */
  orderFlowMaxAgeMs: number;
  /**
   * Funding rate (% per funding interval, OrderFlowSnapshot.fundingRatePct
   * units) at/above this magnitude against the trade direction is crowded
   * positioning and fails the order-flow pillar. 0.05% = 5bps.
   */
  fundingExtremePct: number;
  /** ATR percentile below this is dead compression: session pillar fails. */
  atrPercentileMin: number;
  /** ATR percentile above this with extension is exhausted: fails. */
  atrPercentileMax: number;
  /** Extension (ATR) that, with ATR percentile above max, means exhausted. */
  exhaustedExtensionAtr: number;
  /** Blackout: fail if a high-impact event is within this many minutes ahead. */
  newsBlackoutBeforeMin: number;
  /** Blackout: fail if a high-impact event was within this many minutes ago. */
  newsBlackoutAfterMin: number;
  /** Minimum gross reward:risk (aligned with entryValidation's 2.0). */
  minGrossRR: number;
  /** Max round-trip cost as a fraction of stop distance (entryValidation: 0.15). */
  maxCostToRisk: number;
  /** Relative-strength tolerance in percentage points vs benchmark. */
  rsThresholdPct: number;
  /** Prime windows for NSE/BSE instruments. */
  indiaSessionWindows: SessionWindow[];
  /** Prime windows for crypto/gold (24/7 markets still have prime hours). */
  globalSessionWindows: SessionWindow[];
}

export const DEFAULT_GRADE_CONFIG: GradeConfig = {
  gradeMode: 'a-and-aplus',
  locationMaxDistanceAtr: 0.5,
  locationChaseAtr: 1.8,
  // OrderFlowConnector caches snapshots for 6s; allow grace, not minutes.
  orderFlowMaxAgeMs: 15_000,
  fundingExtremePct: 0.05,
  atrPercentileMin: 10,
  atrPercentileMax: 95,
  exhaustedExtensionAtr: 1.5,
  newsBlackoutBeforeMin: 30,
  newsBlackoutAfterMin: 15,
  minGrossRR: 2.0,
  maxCostToRisk: 0.15,
  rsThresholdPct: 0.5,
  indiaSessionWindows: [
    {
      timezone: 'Asia/Kolkata',
      start: '09:15',
      end: '10:45',
      days: [1, 2, 3, 4, 5],
      label: 'NSE prime'
    }
  ],
  globalSessionWindows: [
    { timezone: 'UTC', start: '07:00', end: '11:00', days: [1, 2, 3, 4, 5], label: 'London' },
    { timezone: 'UTC', start: '13:00', end: '17:00', days: [1, 2, 3, 4, 5], label: 'London/NY overlap' }
  ]
};

/* ------------------------------------------------------------------ */
/* Evidence inputs (one per pillar)                                    */
/* ------------------------------------------------------------------ */

export interface LocationEvidence {
  /** Distance in ATR from price to the nearest direction-aligned zone. */
  distanceToZoneAtr?: number | null;
  /** Price is inside the zone (FVG / order block / value area). */
  insideZone?: boolean | null;
  /** What the zone is, for reasons: 'VWAP' | 'VOLUME_PROFILE' | 'FVG' | 'ORDER_BLOCK' | 'SUPPORT_RESISTANCE' | ... */
  zoneType?: string | null;
  /** Extension in ATR from VWAP/mean in the trade direction (chase gauge). */
  extensionAtr?: number | null;
  reasons?: string[];
}

export interface HtfBiasEvidence {
  /** Higher-timeframe bias, e.g. confluence MtfContext.bias. */
  htfBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null;
  /** Regime label, e.g. MarketRegimeReport.regime / detailedRegime. */
  regime?: string | null;
  /** Explicit MTF alignment flag from diagnostics, if computed. */
  mtfAligned?: boolean | null;
  reasons?: string[];
}

export interface TriggerEvidence {
  /** Liquidity sweep in the trade direction. */
  sweep?: boolean | null;
  /** Displacement (strong impulsive move) after the sweep / trigger. */
  displacement?: boolean | null;
  /** Break of structure in the trade direction. */
  bos?: boolean | null;
  /** Change of character in the trade direction. */
  choch?: boolean | null;
  /** Engulfing candle in the trade direction. */
  engulfing?: boolean | null;
  /** SetupDiagnostics.structureEvent; opposite-side events fail the pillar. */
  structureEvent?: 'BOS_BULL' | 'BOS_BEAR' | 'CHOCH_BULL' | 'CHOCH_BEAR' | 'NONE' | null;
  /** SetupDiagnostics.sweepType; opposite-side sweeps fail the pillar. */
  sweepType?: 'NONE' | 'BULLISH_SWEEP' | 'BEARISH_SWEEP' | null;
  reasons?: string[];
}

export interface OrderFlowEvidence {
  /** Explicit availability; false (or a null evidence object) = missing. */
  available?: boolean | null;
  /** Age of the snapshot in ms. Preferred freshness evidence. */
  ageMs?: number | null;
  /** Snapshot timestamp (epoch ms); age is derived against `nowMs`. */
  timestampMs?: number | null;
  /** "Now" (epoch ms) used only to age `timestampMs`. */
  nowMs?: number | null;
  /** CVD direction over the snapshot window. */
  cvdDirection?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null;
  /** Raw CVD in USD (OrderFlowSnapshot.cvdUsd); sign used if no direction. */
  cvdUsd?: number | null;
  /** CVD divergence direction ('BULLISH' divergence supports a long). */
  cvdDivergence?: 'BULLISH' | 'BEARISH' | 'NONE' | null;
  /** Absorption direction (passive side absorbing aggression). */
  absorptionDirection?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null;
  /** Absorption already judged aligned with the trade direction. */
  absorptionAligned?: boolean | null;
  /** Dominant big-trade / whale direction. */
  bigTradeDirection?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null;
  whaleBuyCount?: number | null;
  whaleSellCount?: number | null;
  /** Open-interest change % over the window (perps). */
  oiChangePct?: number | null;
  /** Price change % over the same window; OI rising + price moving = new
   *  positions in the price direction (up = new longs, down = new shorts). */
  priceChangePct?: number | null;
  /** Funding rate % (OrderFlowSnapshot.fundingRatePct); null for spot. */
  fundingRatePct?: number | null;
  reasons?: string[];
}

export interface InstrumentLike {
  /** Registry marketType: 'binance_futures' | 'binance_spot' | 'nse_index' | ... */
  marketType?: string | null;
  /** Registry timezone: 'UTC' for crypto/gold, 'Asia/Kolkata' for NSE/BSE. */
  timezone?: string | null;
  canonicalId?: string | null;
  symbol?: string | null;
}

export interface SessionVolatilityEvidence {
  instrument?: InstrumentLike | null;
  /** Flat alternatives to `instrument` (instrument fields win). */
  marketType?: string | null;
  timezone?: string | null;
  canonicalId?: string | null;
  symbol?: string | null;
  /** Injectable time: Date or epoch ms. Missing = pillar fails. */
  now?: Date | number | null;
  /** ATR percentile 0-100 (MarketRegimeReport.atrPercentile). */
  atrPercentile?: number | null;
  /** Extension in ATR from VWAP/mean (exhaustion gauge at high percentile). */
  extensionAtr?: number | null;
  /**
   * Signed minutes to the next high-impact event: positive = event is
   * that many minutes in the future, negative = it happened that many
   * minutes ago. null/undefined = calendar unavailable (never faked:
   * the pillar is decided on session + volatility and says so).
   */
  highImpactEventInMinutes?: number | null;
  /** Override prime windows entirely (else chosen by market type). */
  sessionWindows?: SessionWindow[] | null;
  reasons?: string[];
}

export interface RrCostEvidence {
  entry?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  /**
   * Round-trip cost as a fraction of entry price, e.g. 0.0013 = 13bps
   * (costModel.computeRoundTripCostFrac output). NOT basis points.
   */
  roundTripCostFrac?: number | null;
  /** Alias for roundTripCostFrac (same units: fraction of entry). */
  costRate?: number | null;
  /** Precomputed gross reward:risk, if levels are unavailable. */
  grossRR?: number | null;
  /** Precomputed round-trip cost as a fraction of stop distance (cost in R). */
  costToRisk?: number | null;
  reasons?: string[];
}

export interface GradeSetupInput {
  direction: TradeDirection;
  symbol?: string | null;
  canonicalId?: string | null;
  /** Injectable time for the session pillar and order-flow ageing. */
  now?: Date | number | null;
  location?: LocationEvidence | null;
  htfBias?: HtfBiasEvidence | null;
  trigger?: TriggerEvidence | null;
  orderFlow?: OrderFlowEvidence | null;
  sessionVolatility?: SessionVolatilityEvidence | null;
  rrCost?: RrCostEvidence | null;
  /** ATR percentile for volatility sizing; falls back to session evidence. */
  atrPercentile?: number | null;
  config?: Partial<GradeConfig> | null;
}

export interface GradeResult {
  grade: SetupGrade;
  pillars: PillarResult[];
  /** Pillars passed, 0-6. */
  passed: number;
  total: 6;
  canOpen: boolean;
  /** True when the setup must not open under the active mode (shadow-track only). */
  shadowOnly: boolean;
  /** Final size multiplier: grade cap scaled by volatility, never above cap. */
  sizeMultiplier: number;
  /** Volatility component of sizeMultiplier, in [0.5, 1.0]. */
  volatilityMultiplier: number;
  gradeMode: GradeMode;
  reasons: string[];
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function normalizeDirection(
  direction: TradeDirection | string | null | undefined
): NormalizedDirection | null {
  if (!direction) return null;
  const d = String(direction).trim().toUpperCase();
  if (d === 'LONG' || d === 'BUY') return 'LONG';
  if (d === 'SHORT' || d === 'SELL') return 'SHORT';
  return null;
}

function resolveConfig(partial?: Partial<GradeConfig> | null): GradeConfig {
  const cfg: GradeConfig = { ...DEFAULT_GRADE_CONFIG };
  if (!partial) return cfg;
  const numericKeys: Array<keyof GradeConfig> = [
    'locationMaxDistanceAtr',
    'locationChaseAtr',
    'orderFlowMaxAgeMs',
    'fundingExtremePct',
    'atrPercentileMin',
    'atrPercentileMax',
    'exhaustedExtensionAtr',
    'newsBlackoutBeforeMin',
    'newsBlackoutAfterMin',
    'minGrossRR',
    'maxCostToRisk',
    'rsThresholdPct'
  ];
  for (const key of numericKeys) {
    const v = partial[key];
    // Invalid overrides fall back to the default rather than disabling a gate.
    if (isFiniteNumber(v) && (v as number) >= 0) {
      (cfg as unknown as Record<string, unknown>)[key] = v;
    }
  }
  if (
    partial.gradeMode === 'aplus-only' ||
    partial.gradeMode === 'a-and-aplus' ||
    partial.gradeMode === 'off'
  ) {
    cfg.gradeMode = partial.gradeMode;
  }
  if (Array.isArray(partial.indiaSessionWindows) && partial.indiaSessionWindows.length > 0) {
    cfg.indiaSessionWindows = partial.indiaSessionWindows;
  }
  if (Array.isArray(partial.globalSessionWindows) && partial.globalSessionWindows.length > 0) {
    cfg.globalSessionWindows = partial.globalSessionWindows;
  }
  return cfg;
}

function pillar(
  name: PillarName,
  pass: boolean,
  score: number,
  reasons: string[],
  callerReasons?: string[]
): PillarResult {
  const all = [...reasons];
  if (callerReasons) {
    for (const r of callerReasons) {
      if (typeof r === 'string' && r.trim()) all.push(r);
    }
  }
  return {
    name,
    pass,
    score: Math.max(0, Math.min(100, Math.round(score))),
    reasons: all
  };
}

function biasWord(dir: NormalizedDirection): 'BULLISH' | 'BEARISH' {
  return dir === 'LONG' ? 'BULLISH' : 'BEARISH';
}

/* ------------------------------------------------------------------ */
/* Pillar 1: location                                                  */
/* ------------------------------------------------------------------ */

export function evaluateLocation(
  evidence: LocationEvidence | null | undefined,
  config?: Partial<GradeConfig> | null
): PillarResult {
  const cfg = resolveConfig(config);
  if (!evidence) {
    return pillar('location', false, 0, ['location evidence missing: no zone proximity data']);
  }
  const reasons: string[] = [];
  const zone = evidence.zoneType ? ` (${evidence.zoneType})` : '';
  const ext = evidence.extensionAtr;
  if (isFiniteNumber(ext) && ext > cfg.locationChaseAtr) {
    reasons.push(
      `chasing: extension ${ext.toFixed(2)} ATR exceeds ${cfg.locationChaseAtr.toFixed(2)} ATR chase limit`
    );
    return pillar('location', false, 0, reasons, evidence.reasons);
  }
  if (evidence.insideZone === true) {
    reasons.push(`price inside zone${zone}`);
    if (isFiniteNumber(ext)) reasons.push(`extension ${ext.toFixed(2)} ATR within chase limit`);
    return pillar('location', true, 100, reasons, evidence.reasons);
  }
  const dist = evidence.distanceToZoneAtr;
  if (!isFiniteNumber(dist)) {
    reasons.push(
      evidence.insideZone === false
        ? `not inside a zone${zone} and no zone distance evidence`
        : 'location evidence missing: no zone distance or inside-zone flag'
    );
    return pillar('location', false, 0, reasons, evidence.reasons);
  }
  if (dist < 0) {
    reasons.push(`invalid zone distance ${dist} ATR`);
    return pillar('location', false, 0, reasons, evidence.reasons);
  }
  if (dist <= cfg.locationMaxDistanceAtr) {
    reasons.push(
      `price ${dist.toFixed(2)} ATR from nearest zone${zone} (<= ${cfg.locationMaxDistanceAtr.toFixed(2)} ATR)`
    );
    const score = 100 - (dist / Math.max(cfg.locationMaxDistanceAtr, 1e-9)) * 30;
    return pillar('location', true, score, reasons, evidence.reasons);
  }
  reasons.push(
    `price ${dist.toFixed(2)} ATR from nearest zone${zone} (> ${cfg.locationMaxDistanceAtr.toFixed(2)} ATR): no location edge`
  );
  return pillar('location', false, Math.max(0, 50 - dist * 20), reasons, evidence.reasons);
}

/* ------------------------------------------------------------------ */
/* Pillar 2: HTF bias                                                  */
/* ------------------------------------------------------------------ */

function regimeDirection(regime: string): 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null {
  const r = regime.trim().toUpperCase();
  if (r.includes('BULL')) return 'BULLISH';
  if (r.includes('BEAR')) return 'BEARISH';
  if (
    r === 'RANGING' || r === 'CHOP' || r === 'SIDEWAYS' ||
    r === 'HIGH_VOLATILITY' || r === 'LOW_VOLUME' || r === 'LOW_VOLATILITY' ||
    r === 'UNFAVORABLE' || r === 'BREAKOUT' || r === 'REVERSAL'
  ) {
    return 'NEUTRAL';
  }
  return null;
}

export function evaluateHtfBias(
  direction: TradeDirection,
  evidence: HtfBiasEvidence | null | undefined,
  config?: Partial<GradeConfig> | null
): PillarResult {
  void config;
  const dir = normalizeDirection(direction);
  if (!dir) {
    return pillar('htfBias', false, 0, [`invalid trade direction (${String(direction)})`]);
  }
  if (!evidence) {
    return pillar('htfBias', false, 0, ['HTF bias evidence missing']);
  }
  const want = biasWord(dir);
  const opposite = want === 'BULLISH' ? 'BEARISH' : 'BULLISH';
  const reasons: string[] = [];

  if (evidence.mtfAligned === false) {
    reasons.push('MTF alignment explicitly false: counter to higher timeframe');
    return pillar('htfBias', false, 0, reasons, evidence.reasons);
  }
  if (evidence.htfBias === 'NEUTRAL') {
    reasons.push('HTF bias NEUTRAL: no higher-timeframe confirmation');
    return pillar('htfBias', false, 0, reasons, evidence.reasons);
  }
  if (evidence.htfBias === opposite) {
    reasons.push(`HTF bias ${opposite} opposes ${dir} trade`);
    return pillar('htfBias', false, 0, reasons, evidence.reasons);
  }
  const regimeDir = evidence.regime ? regimeDirection(evidence.regime) : null;
  if (regimeDir === opposite) {
    reasons.push(`regime ${evidence.regime} opposes ${dir} trade`);
    return pillar('htfBias', false, 0, reasons, evidence.reasons);
  }
  if (evidence.htfBias === want) {
    reasons.push(`HTF bias ${want} aligns with ${dir}`);
    if (regimeDir === want) reasons.push(`regime ${evidence.regime} confirms`);
    return pillar('htfBias', true, regimeDir === want ? 100 : 85, reasons, evidence.reasons);
  }
  // No explicit HTF bias: regime + explicit MTF alignment together can
  // confirm, but neither one alone is HTF confirmation.
  if (regimeDir === want && evidence.mtfAligned === true) {
    reasons.push(`regime ${evidence.regime} aligns with ${dir} and MTF alignment confirmed`);
    return pillar('htfBias', true, 80, reasons, evidence.reasons);
  }
  reasons.push('HTF bias evidence missing: no aligned bias, or regime without MTF confirmation');
  return pillar('htfBias', false, 0, reasons, evidence.reasons);
}

/* ------------------------------------------------------------------ */
/* Pillar 3: trigger                                                   */
/* ------------------------------------------------------------------ */

export function evaluateTrigger(
  direction: TradeDirection,
  evidence: TriggerEvidence | null | undefined,
  config?: Partial<GradeConfig> | null
): PillarResult {
  void config;
  const dir = normalizeDirection(direction);
  if (!dir) {
    return pillar('trigger', false, 0, [`invalid trade direction (${String(direction)})`]);
  }
  if (!evidence) {
    return pillar('trigger', false, 0, ['trigger evidence missing']);
  }
  const reasons: string[] = [];

  const event = evidence.structureEvent ?? null;
  const alignedEvent = dir === 'LONG' ? ['BOS_BULL', 'CHOCH_BULL'] : ['BOS_BEAR', 'CHOCH_BEAR'];
  const oppositeEvent = dir === 'LONG' ? ['BOS_BEAR', 'CHOCH_BEAR'] : ['BOS_BULL', 'CHOCH_BULL'];
  if (event && oppositeEvent.includes(event)) {
    reasons.push(`structure event ${event} opposes ${dir} trade`);
    return pillar('trigger', false, 0, reasons, evidence.reasons);
  }
  const sweepType = evidence.sweepType ?? null;
  if (
    (dir === 'LONG' && sweepType === 'BEARISH_SWEEP') ||
    (dir === 'SHORT' && sweepType === 'BULLISH_SWEEP')
  ) {
    reasons.push(`sweep type ${sweepType} opposes ${dir} trade`);
    return pillar('trigger', false, 0, reasons, evidence.reasons);
  }

  const sweep = evidence.sweep === true ||
    (dir === 'LONG' ? sweepType === 'BULLISH_SWEEP' : sweepType === 'BEARISH_SWEEP');
  const displacement = evidence.displacement === true;
  const bos = evidence.bos === true || (event !== null && event.startsWith('BOS') && alignedEvent.includes(event));
  const choch = evidence.choch === true || (event !== null && event.startsWith('CHOCH') && alignedEvent.includes(event));
  const engulfing = evidence.engulfing === true;

  const anyEvidence =
    evidence.sweep != null || evidence.displacement != null || evidence.bos != null ||
    evidence.choch != null || evidence.engulfing != null ||
    (event !== null && event !== 'NONE') || (sweepType !== null && sweepType !== 'NONE');
  if (!anyEvidence) {
    reasons.push('trigger evidence missing: no sweep/displacement/BOS/CHoCH/engulfing data');
    return pillar('trigger', false, 0, reasons, evidence.reasons);
  }

  const strong: string[] = [];
  if (sweep && displacement) strong.push('liquidity sweep + displacement');
  if (bos) strong.push('BOS in trade direction');
  if (choch) strong.push('CHoCH in trade direction');
  if (engulfing) strong.push('engulfing candle in trade direction');

  if (strong.length > 0) {
    reasons.push(`strong trigger: ${strong.join(', ')}`);
    const score = sweep && displacement ? 100 : bos || choch ? 90 : 75;
    return pillar('trigger', true, score, reasons, evidence.reasons);
  }
  if (sweep && !displacement) {
    reasons.push('sweep without displacement is not a trigger');
  } else if (displacement && !sweep) {
    reasons.push('displacement without sweep/BOS/CHoCH/engulfing is not a confirmed trigger');
  } else {
    reasons.push('no strong trigger fired');
  }
  return pillar('trigger', false, 0, reasons, evidence.reasons);
}

/* ------------------------------------------------------------------ */
/* Pillar 4: order flow                                                */
/* ------------------------------------------------------------------ */

/**
 * Pass requires fresh evidence AND at least two independent aligned
 * signals (CVD, CVD divergence, absorption, big trades, OI rising with
 * price) with aligned > opposing. One signal is an anecdote, not
 * confirmation. Funding is a veto only: extreme funding against the
 * direction fails the pillar; benign funding earns no credit.
 * flowBias is deliberately not counted — it is derived from the same
 * snapshot fields and would double-count CVD.
 */
export function evaluateOrderFlow(
  direction: TradeDirection,
  evidence: OrderFlowEvidence | null | undefined,
  config?: Partial<GradeConfig> | null
): PillarResult {
  const cfg = resolveConfig(config);
  const dir = normalizeDirection(direction);
  if (!dir) {
    return pillar('orderFlow', false, 0, [`invalid trade direction (${String(direction)})`]);
  }
  if (!evidence || evidence.available === false) {
    return pillar('orderFlow', false, 0, ['order flow evidence missing']);
  }
  const reasons: string[] = [];

  // Freshness: unknown age is not fresh.
  let ageMs: number | null = null;
  if (isFiniteNumber(evidence.ageMs)) {
    ageMs = evidence.ageMs;
  } else if (isFiniteNumber(evidence.timestampMs) && isFiniteNumber(evidence.nowMs)) {
    ageMs = evidence.nowMs - evidence.timestampMs;
  }
  if (ageMs === null) {
    reasons.push('order flow freshness unknown: no age/timestamp evidence');
    return pillar('orderFlow', false, 0, reasons, evidence.reasons);
  }
  if (ageMs < 0) {
    reasons.push(`order flow timestamp in the future (age ${Math.round(ageMs)}ms): clock skew`);
    return pillar('orderFlow', false, 0, reasons, evidence.reasons);
  }
  if (ageMs > cfg.orderFlowMaxAgeMs) {
    reasons.push(
      `order flow stale: age ${Math.round(ageMs)}ms exceeds ${cfg.orderFlowMaxAgeMs}ms`
    );
    return pillar('orderFlow', false, 0, reasons, evidence.reasons);
  }

  // Funding veto (crowded positioning against the trade).
  const funding = evidence.fundingRatePct;
  if (isFiniteNumber(funding)) {
    const crowdedAgainst =
      (dir === 'LONG' && funding >= cfg.fundingExtremePct) ||
      (dir === 'SHORT' && funding <= -cfg.fundingExtremePct);
    if (crowdedAgainst) {
      reasons.push(
        `funding ${funding.toFixed(4)}% extreme against ${dir} (limit ${cfg.fundingExtremePct}%): crowded positioning`
      );
      return pillar('orderFlow', false, 0, reasons, evidence.reasons);
    }
    reasons.push(`funding ${funding.toFixed(4)}% not extreme against ${dir}`);
  }

  const want = biasWord(dir);
  let aligned = 0;
  let opposing = 0;
  const tally = (label: string, signal: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null) => {
    if (signal === null || signal === 'NEUTRAL') return;
    if (signal === want) {
      aligned += 1;
      reasons.push(`${label} aligned (${signal})`);
    } else {
      opposing += 1;
      reasons.push(`${label} opposing (${signal})`);
    }
  };

  // CVD: explicit direction wins; otherwise sign of cvdUsd.
  let cvd: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null = evidence.cvdDirection ?? null;
  if (cvd === null && isFiniteNumber(evidence.cvdUsd)) {
    cvd = evidence.cvdUsd > 0 ? 'BULLISH' : evidence.cvdUsd < 0 ? 'BEARISH' : 'NEUTRAL';
  }
  tally('CVD', cvd);

  tally(
    'CVD divergence',
    evidence.cvdDivergence === 'NONE' ? null : evidence.cvdDivergence ?? null
  );

  let absorption: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null =
    evidence.absorptionDirection ?? null;
  if (absorption === null && evidence.absorptionAligned === true) absorption = want;
  if (absorption === null && evidence.absorptionAligned === false) {
    absorption = want === 'BULLISH' ? 'BEARISH' : 'BULLISH';
  }
  tally('absorption', absorption);

  let bigTrades: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null =
    evidence.bigTradeDirection ?? null;
  if (
    bigTrades === null &&
    isFiniteNumber(evidence.whaleBuyCount) &&
    isFiniteNumber(evidence.whaleSellCount)
  ) {
    bigTrades =
      evidence.whaleBuyCount > evidence.whaleSellCount
        ? 'BULLISH'
        : evidence.whaleSellCount > evidence.whaleBuyCount
          ? 'BEARISH'
          : 'NEUTRAL';
  }
  tally('big trades', bigTrades);

  // OI rising with price: new positions in the direction price moved.
  if (isFiniteNumber(evidence.oiChangePct) && isFiniteNumber(evidence.priceChangePct)) {
    if (evidence.oiChangePct > 0 && evidence.priceChangePct !== 0) {
      tally('OI rising with price', evidence.priceChangePct > 0 ? 'BULLISH' : 'BEARISH');
    } else if (evidence.oiChangePct <= 0) {
      reasons.push('OI not rising: no new-position confirmation');
    }
  }

  if (aligned >= 2 && aligned > opposing) {
    reasons.push(`order flow confirms ${dir}: ${aligned} aligned vs ${opposing} opposing (age ${Math.round(ageMs)}ms)`);
    return pillar('orderFlow', true, Math.min(100, 60 + aligned * 10 - opposing * 10), reasons, evidence.reasons);
  }
  if (aligned === 0 && opposing === 0) {
    reasons.push('order flow has no directional confirmation signals');
  } else if (aligned < 2) {
    reasons.push(
      `insufficient order flow confirmation: ${aligned} aligned signal(s), need at least 2 independent`
    );
  } else {
    reasons.push(`order flow conflicted: ${aligned} aligned vs ${opposing} opposing`);
  }
  return pillar('orderFlow', false, Math.max(0, aligned * 20 - opposing * 10), reasons, evidence.reasons);
}

/* ------------------------------------------------------------------ */
/* Pillar 5: session + volatility + news                               */
/* ------------------------------------------------------------------ */

const WEEKDAY_ISO: Record<string, number> = {
  Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7
};

interface LocalClock {
  minutes: number; // minutes since local midnight
  isoWeekday: number; // 1=Mon..7=Sun
  hhmm: string;
}

/** Wall-clock parts in an IANA timezone via Intl; null on bad timezone. */
function localClock(epochMs: number, timezone: string): LocalClock | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(new Date(epochMs));
    const map: Record<string, string> = {};
    for (const p of parts) map[p.type] = p.value;
    const hour = Number(map.hour === '24' ? '0' : map.hour);
    const minute = Number(map.minute);
    const isoWeekday = WEEKDAY_ISO[map.weekday];
    if (!Number.isFinite(hour) || !Number.isFinite(minute) || !isoWeekday) return null;
    return {
      minutes: hour * 60 + minute,
      isoWeekday,
      hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
    };
  } catch {
    return null;
  }
}

function parseHhMm(value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

function inWindow(clock: LocalClock, window: SessionWindow): boolean {
  const start = parseHhMm(window.start);
  const end = parseHhMm(window.end);
  if (start === null || end === null || end <= start) return false;
  if (window.days && window.days.length > 0 && !window.days.includes(clock.isoWeekday)) {
    return false;
  }
  return clock.minutes >= start && clock.minutes < end;
}

const INDIA_SYMBOL_RE =
  /(NIFTY|SENSEX|INDIAVIX|\.NS$|\.BO$|^NSE:|^BSE:)/;

function isIndiaMarket(evidence: SessionVolatilityEvidence): boolean | null {
  const inst = evidence.instrument ?? {};
  const marketType = (inst.marketType ?? evidence.marketType ?? '').toLowerCase();
  const timezone = inst.timezone ?? evidence.timezone ?? null;
  const symbol = (inst.symbol ?? evidence.symbol ?? inst.canonicalId ?? evidence.canonicalId ?? '')
    .toUpperCase();
  if (marketType.startsWith('nse_') || marketType.startsWith('bse_')) return true;
  if (marketType.startsWith('binance_') || marketType === 'solana_dex') return false;
  if (timezone === 'Asia/Kolkata') return true;
  if (symbol && INDIA_SYMBOL_RE.test(symbol)) return true;
  if (timezone) return false; // a non-IST timezone is a global-market instrument
  if (symbol) return false;
  return null; // no instrument evidence at all
}

export function evaluateSessionVolatility(
  evidence: SessionVolatilityEvidence | null | undefined,
  config?: Partial<GradeConfig> | null
): PillarResult {
  const cfg = resolveConfig(config);
  if (!evidence) {
    return pillar('sessionVolatility', false, 0, ['session/volatility evidence missing']);
  }
  const reasons: string[] = [];
  let pass = true;

  // --- Session window ---
  const nowMs =
    evidence.now instanceof Date
      ? evidence.now.getTime()
      : isFiniteNumber(evidence.now)
        ? evidence.now
        : null;
  const windows =
    evidence.sessionWindows && evidence.sessionWindows.length > 0
      ? evidence.sessionWindows
      : null;
  const india = windows ? null : isIndiaMarket(evidence);
  const activeWindows = windows ?? (india === true ? cfg.indiaSessionWindows : cfg.globalSessionWindows);

  if (nowMs === null || !Number.isFinite(nowMs)) {
    pass = false;
    reasons.push('time evidence missing: session cannot be verified');
  } else if (!windows && india === null) {
    pass = false;
    reasons.push('instrument evidence missing: cannot determine session windows');
  } else {
    let matched: { window: SessionWindow; clock: LocalClock } | null = null;
    let firstClock: { window: SessionWindow; clock: LocalClock } | null = null;
    let badTimezone = false;
    for (const window of activeWindows) {
      const clock = localClock(nowMs, window.timezone);
      if (!clock) {
        badTimezone = true;
        continue;
      }
      if (!firstClock) firstClock = { window, clock };
      if (inWindow(clock, window)) {
        matched = { window, clock };
        break;
      }
    }
    if (matched) {
      reasons.push(
        `in prime session ${matched.window.label ?? ''} ${matched.window.start}-${matched.window.end} ${matched.window.timezone} (local ${matched.clock.hhmm})`.replace(/\s+/g, ' ')
      );
    } else {
      pass = false;
      if (badTimezone && !firstClock) {
        reasons.push('invalid session timezone: session cannot be verified');
      } else if (firstClock) {
        const desc = activeWindows
          .map(w => `${w.label ?? 'window'} ${w.start}-${w.end} ${w.timezone}`)
          .join(', ');
        reasons.push(
          `outside prime session (local ${firstClock.clock.hhmm} ${firstClock.window.timezone}; prime: ${desc})`
        );
      } else {
        reasons.push('no session windows configured');
      }
    }
  }

  // --- ATR percentile ---
  const atrPct = evidence.atrPercentile;
  if (!isFiniteNumber(atrPct) || atrPct < 0 || atrPct > 100) {
    pass = false;
    reasons.push('ATR percentile evidence missing or invalid');
  } else if (atrPct < cfg.atrPercentileMin) {
    pass = false;
    reasons.push(
      `ATR percentile ${atrPct.toFixed(0)} below ${cfg.atrPercentileMin}: dead compression, no follow-through expected`
    );
  } else if (atrPct > cfg.atrPercentileMax) {
    const ext = evidence.extensionAtr;
    if (!isFiniteNumber(ext)) {
      pass = false;
      reasons.push(
        `ATR percentile ${atrPct.toFixed(0)} above ${cfg.atrPercentileMax} and extension evidence missing: exhaustion cannot be ruled out`
      );
    } else if (ext > cfg.exhaustedExtensionAtr) {
      pass = false;
      reasons.push(
        `ATR percentile ${atrPct.toFixed(0)} above ${cfg.atrPercentileMax} with extension ${ext.toFixed(2)} ATR: exhausted move`
      );
    } else {
      reasons.push(
        `ATR percentile ${atrPct.toFixed(0)} elevated but extension ${ext.toFixed(2)} ATR not exhausted`
      );
    }
  } else {
    reasons.push(`ATR percentile ${atrPct.toFixed(0)} in tradeable range`);
  }

  // --- News blackout ---
  const eventIn = evidence.highImpactEventInMinutes;
  if (!isFiniteNumber(eventIn)) {
    // Never fake a checked calendar; the pillar stands on session+vol.
    reasons.push('news calendar unavailable');
  } else if (eventIn <= cfg.newsBlackoutBeforeMin && eventIn >= -cfg.newsBlackoutAfterMin) {
    pass = false;
    reasons.push(
      eventIn >= 0
        ? `news blackout: high-impact event in ${eventIn.toFixed(0)}m (window ${cfg.newsBlackoutBeforeMin}m before)`
        : `news blackout: high-impact event ${Math.abs(eventIn).toFixed(0)}m ago (window ${cfg.newsBlackoutAfterMin}m after)`
    );
  } else {
    reasons.push(
      eventIn > 0
        ? `next high-impact event in ${eventIn.toFixed(0)}m, outside blackout`
        : `last high-impact event ${Math.abs(eventIn).toFixed(0)}m ago, outside blackout`
    );
  }

  return pillar('sessionVolatility', pass, pass ? 100 : 0, reasons, evidence.reasons);
}

/* ------------------------------------------------------------------ */
/* Pillar 6: RR / cost                                                 */
/* ------------------------------------------------------------------ */

/**
 * Aligned with entryValidation.validateEntryLevels: gross R:R >= 2.0 and
 * round-trip cost <= 15% of the stop distance. Net R (gross minus cost
 * in R) is reported in reasons. Unknown cost is not zero cost: without
 * cost evidence the pillar fails.
 */
export function evaluateRrCost(
  direction: TradeDirection,
  evidence: RrCostEvidence | null | undefined,
  config?: Partial<GradeConfig> | null
): PillarResult {
  const cfg = resolveConfig(config);
  const dir = normalizeDirection(direction);
  if (!dir) {
    return pillar('rrCost', false, 0, [`invalid trade direction (${String(direction)})`]);
  }
  if (!evidence) {
    return pillar('rrCost', false, 0, ['RR/cost evidence missing: no entry/SL/TP levels']);
  }
  const reasons: string[] = [];
  const { entry, stopLoss, takeProfit } = evidence;
  const hasLevels = isFiniteNumber(entry) && isFiniteNumber(stopLoss) && isFiniteNumber(takeProfit);

  let grossRR: number | null = null;
  let costToRisk: number | null = isFiniteNumber(evidence.costToRisk)
    ? evidence.costToRisk
    : null;

  if (hasLevels) {
    if ((entry as number) <= 0) {
      reasons.push(`invalid entry price (${entry})`);
      return pillar('rrCost', false, 0, reasons, evidence.reasons);
    }
    const validSl = dir === 'LONG' ? (stopLoss as number) < (entry as number) : (stopLoss as number) > (entry as number);
    const validTp = dir === 'LONG' ? (takeProfit as number) > (entry as number) : (takeProfit as number) < (entry as number);
    if (!validSl || !validTp) {
      reasons.push(`invalid SL/TP placement for ${dir} @ ${entry}`);
      return pillar('rrCost', false, 0, reasons, evidence.reasons);
    }
    const riskDistance = Math.abs((entry as number) - (stopLoss as number));
    const rewardDistance = Math.abs((takeProfit as number) - (entry as number));
    grossRR = riskDistance > 0 ? rewardDistance / riskDistance : 0;
    const costFrac = isFiniteNumber(evidence.roundTripCostFrac)
      ? evidence.roundTripCostFrac
      : isFiniteNumber(evidence.costRate)
        ? evidence.costRate
        : null;
    if (costToRisk === null && costFrac !== null) {
      const stopDistFrac = riskDistance / (entry as number);
      costToRisk = stopDistFrac > 0 ? costFrac / stopDistFrac : null;
    }
  } else if (isFiniteNumber(evidence.grossRR)) {
    grossRR = evidence.grossRR;
    reasons.push('using precomputed gross RR (levels not supplied)');
  } else {
    reasons.push('RR/cost evidence missing: entry/SL/TP levels (or precomputed grossRR) required');
    return pillar('rrCost', false, 0, reasons, evidence.reasons);
  }

  if (costToRisk === null || costToRisk < 0) {
    reasons.push('cost evidence missing: round-trip cost unknown is not zero cost');
    return pillar('rrCost', false, 0, reasons, evidence.reasons);
  }

  const netRR = grossRR - costToRisk;
  let pass = true;
  if (grossRR + 1e-9 < cfg.minGrossRR) {
    pass = false;
    reasons.push(`gross RR 1:${grossRR.toFixed(2)} below minimum 1:${cfg.minGrossRR.toFixed(2)}`);
  }
  if (costToRisk > cfg.maxCostToRisk) {
    pass = false;
    reasons.push(
      `fee/slippage trap: round-trip cost is ${(costToRisk * 100).toFixed(0)}% of stop distance (max ${(cfg.maxCostToRisk * 100).toFixed(0)}%)`
    );
  }
  if (pass) {
    reasons.push(
      `gross RR 1:${grossRR.toFixed(2)}, cost ${(costToRisk * 100).toFixed(0)}% of stop, net RR 1:${netRR.toFixed(2)} after costs`
    );
  } else {
    reasons.push(`net RR 1:${netRR.toFixed(2)} after costs`);
  }
  const score = pass ? Math.min(100, 60 + netRR * 15) : Math.max(0, Math.min(50, grossRR * 15));
  return pillar('rrCost', pass, score, reasons, evidence.reasons);
}

/* ------------------------------------------------------------------ */
/* Volatility sizing                                                   */
/* ------------------------------------------------------------------ */

/**
 * Volatility size scalar in [0.5, 1.0] from ATR percentile:
 * dead (<=10) or exhausted (>=95) volatility halves size, the healthy
 * mid-range (30-70) sizes fully, with linear ramps between. Missing or
 * invalid percentile returns the 0.5 floor — unknown volatility is
 * sized conservatively, never at full size.
 */
export function volatilitySizeMultiplier(atrPercentile?: number | null): number {
  if (!isFiniteNumber(atrPercentile) || atrPercentile < 0 || atrPercentile > 100) {
    return 0.5;
  }
  const p = atrPercentile;
  let m: number;
  if (p <= 10) m = 0.5;
  else if (p < 30) m = 0.5 + ((p - 10) / 20) * 0.5;
  else if (p <= 70) m = 1.0;
  else if (p < 95) m = 1.0 - ((p - 70) / 25) * 0.5;
  else m = 0.5;
  return Math.max(0.5, Math.min(1.0, Number(m.toFixed(4))));
}

/** Grade size cap before volatility scaling: A+ 1.0, A 0.5, B/C 0. */
export function gradeSizeMultiplier(grade: SetupGrade): number {
  switch (grade) {
    case 'A+':
      return 1.0;
    case 'A':
      return 0.5;
    default:
      return 0;
  }
}

/**
 * Final size multiplier = grade cap x volatility scalar. Because the
 * volatility scalar is <= 1, the result can never exceed the grade cap;
 * B/C are always 0.
 */
export function combinedSizeMultiplier(
  grade: SetupGrade,
  atrPercentile?: number | null
): number {
  const cap = gradeSizeMultiplier(grade);
  if (cap === 0) return 0;
  return Number(Math.min(cap, cap * volatilitySizeMultiplier(atrPercentile)).toFixed(4));
}

export function gradeForPassedCount(passed: number): SetupGrade {
  if (passed >= 6) return 'A+';
  if (passed === 5) return 'A';
  if (passed === 4) return 'B';
  return 'C';
}

/* ------------------------------------------------------------------ */
/* gradeSetup                                                          */
/* ------------------------------------------------------------------ */

export function gradeSetup(
  input: GradeSetupInput,
  configOverride?: Partial<GradeConfig> | null
): GradeResult {
  const cfg = resolveConfig({ ...(input?.config ?? {}), ...(configOverride ?? {}) });
  const direction = input?.direction;
  const nowMs =
    input?.now instanceof Date
      ? input.now.getTime()
      : isFiniteNumber(input?.now)
        ? input.now
        : null;

  // Fill injectable time / instrument identity from the top level so the
  // coordinator does not have to repeat it inside each evidence object.
  const sessionEvidence: SessionVolatilityEvidence = {
    ...(input?.sessionVolatility ?? {}),
    now: input?.sessionVolatility?.now ?? (nowMs !== null ? nowMs : null),
    symbol: input?.sessionVolatility?.symbol ?? input?.symbol ?? null,
    canonicalId: input?.sessionVolatility?.canonicalId ?? input?.canonicalId ?? null
  };
  const orderFlowEvidence: OrderFlowEvidence | null = input?.orderFlow
    ? {
        ...input.orderFlow,
        nowMs: input.orderFlow.nowMs ?? nowMs
      }
    : null;

  const pillars: PillarResult[] = [
    evaluateLocation(input?.location, cfg),
    evaluateHtfBias(direction, input?.htfBias, cfg),
    evaluateTrigger(direction, input?.trigger, cfg),
    evaluateOrderFlow(direction, orderFlowEvidence, cfg),
    evaluateSessionVolatility(
      input?.sessionVolatility || nowMs !== null || input?.symbol || input?.canonicalId
        ? sessionEvidence
        : null,
      cfg
    ),
    evaluateRrCost(direction, input?.rrCost, cfg)
  ];

  const passed = pillars.filter(p => p.pass).length;
  const grade = gradeForPassedCount(passed);

  let canOpen: boolean;
  if (cfg.gradeMode === 'off') canOpen = true;
  else if (cfg.gradeMode === 'aplus-only') canOpen = grade === 'A+';
  else canOpen = grade === 'A+' || grade === 'A';

  const atrPercentile = isFiniteNumber(input?.atrPercentile)
    ? input.atrPercentile
    : isFiniteNumber(input?.sessionVolatility?.atrPercentile)
      ? input.sessionVolatility.atrPercentile
      : null;
  const volatilityMultiplier = volatilitySizeMultiplier(atrPercentile);
  const sizeMultiplier = combinedSizeMultiplier(grade, atrPercentile);

  const failed = pillars.filter(p => !p.pass).map(p => p.name);
  const reasons: string[] = [
    `grade ${grade} (${passed}/6 pillars passed)`,
    failed.length > 0 ? `failed pillars: ${failed.join(', ')}` : 'all pillars passed'
  ];
  if (cfg.gradeMode === 'off') {
    reasons.push(
      'gradeMode off: grading advisory only, canOpen true; sizeMultiplier still follows grade (B/C = 0) as a guard'
    );
  } else if (cfg.gradeMode === 'aplus-only') {
    reasons.push(
      canOpen ? 'gradeMode aplus-only: 6/6 setup may open' : 'gradeMode aplus-only: only 6/6 may open, shadow-only'
    );
  } else {
    reasons.push(canOpen ? `${grade} setup may open` : `${grade} setup is shadow-only, do not open`);
  }
  reasons.push(
    atrPercentile === null
      ? `volatility multiplier ${volatilityMultiplier.toFixed(2)} (ATR percentile missing, conservative floor)`
      : `volatility multiplier ${volatilityMultiplier.toFixed(2)} at ATR percentile ${atrPercentile.toFixed(0)}`
  );
  reasons.push(`size multiplier ${sizeMultiplier.toFixed(2)} (grade cap ${gradeSizeMultiplier(grade).toFixed(2)})`);

  return {
    grade,
    pillars,
    passed,
    total: 6,
    canOpen,
    shadowOnly: !canOpen,
    sizeMultiplier,
    volatilityMultiplier,
    gradeMode: cfg.gradeMode,
    reasons
  };
}

/* ------------------------------------------------------------------ */
/* Relative strength (advisory helper, not a pillar)                   */
/* ------------------------------------------------------------------ */

export interface RelativeStrengthResult {
  pass: boolean;
  /** assetReturnPct - benchmarkReturnPct, in percentage points; null if missing. */
  relativeStrengthPct: number | null;
  reasons: string[];
}

/**
 * Longs should not lag their benchmark and shorts should not fight a
 * relatively strong asset. Fails when relative strength is against the
 * trade direction by more than `thresholdPct` percentage points
 * (default DEFAULT_GRADE_CONFIG.rsThresholdPct = 0.5pp). Missing
 * returns fail: unknown relative strength is not confirmation.
 */
export function evaluateRelativeStrength(
  direction: TradeDirection,
  assetReturnPct: number | null | undefined,
  benchmarkReturnPct: number | null | undefined,
  options?: { thresholdPct?: number } | null
): RelativeStrengthResult {
  const dir = normalizeDirection(direction);
  if (!dir) {
    return { pass: false, relativeStrengthPct: null, reasons: [`invalid trade direction (${String(direction)})`] };
  }
  if (!isFiniteNumber(assetReturnPct) || !isFiniteNumber(benchmarkReturnPct)) {
    return {
      pass: false,
      relativeStrengthPct: null,
      reasons: ['relative strength evidence missing: asset/benchmark returns required']
    };
  }
  const threshold =
    options && isFiniteNumber(options.thresholdPct) && options.thresholdPct >= 0
      ? options.thresholdPct
      : DEFAULT_GRADE_CONFIG.rsThresholdPct;
  const rs = Number((assetReturnPct - benchmarkReturnPct).toFixed(4));
  if (dir === 'LONG' && rs < -threshold) {
    return {
      pass: false,
      relativeStrengthPct: rs,
      reasons: [`long underperforms benchmark by ${Math.abs(rs).toFixed(2)}pp (tolerance ${threshold}pp)`]
    };
  }
  if (dir === 'SHORT' && rs > threshold) {
    return {
      pass: false,
      relativeStrengthPct: rs,
      reasons: [`short fights relative strength: asset outperforms benchmark by ${rs.toFixed(2)}pp (tolerance ${threshold}pp)`]
    };
  }
  return {
    pass: true,
    relativeStrengthPct: rs,
    reasons: [
      `relative strength ${rs >= 0 ? '+' : ''}${rs.toFixed(2)}pp vs benchmark acceptable for ${dir}`
    ]
  };
}

export interface RelativeStrengthCandidate {
  symbol: string;
  direction: TradeDirection;
  returnPct: number | null | undefined;
  benchmarkReturnPct: number | null | undefined;
}

export interface RankedRelativeStrength extends RelativeStrengthCandidate {
  relativeStrengthPct: number | null;
  pass: boolean;
  rank: number; // 1 = strongest in trade direction
}

/**
 * Rank candidates by relative strength in their trade direction
 * (longs: highest RS first; shorts: lowest RS first). Candidates with
 * missing returns rank last and never pass.
 */
export function relativeStrengthRank(
  candidates: RelativeStrengthCandidate[],
  options?: { thresholdPct?: number } | null
): RankedRelativeStrength[] {
  const scored = (candidates ?? []).map(c => {
    const res = evaluateRelativeStrength(c.direction, c.returnPct, c.benchmarkReturnPct, options);
    const dir = normalizeDirection(c.direction);
    // Direction-adjusted strength: higher is always better for the trade.
    const strength =
      res.relativeStrengthPct === null
        ? null
        : dir === 'SHORT'
          ? -res.relativeStrengthPct
          : res.relativeStrengthPct;
    return { ...c, relativeStrengthPct: res.relativeStrengthPct, pass: res.pass, strength };
  });
  scored.sort((a, b) => {
    if (a.strength === null && b.strength === null) return 0;
    if (a.strength === null) return 1;
    if (b.strength === null) return -1;
    return b.strength - a.strength;
  });
  return scored.map((c, i) => ({
    symbol: c.symbol,
    direction: c.direction,
    returnPct: c.returnPct,
    benchmarkReturnPct: c.benchmarkReturnPct,
    relativeStrengthPct: c.relativeStrengthPct,
    pass: c.pass,
    rank: i + 1
  }));
}

/* ------------------------------------------------------------------ */
/* Correlation clusters                                                */
/* ------------------------------------------------------------------ */

export type CorrelationCluster =
  | 'crypto-majors'
  | 'india-indices'
  | 'gold'
  | `other:${string}`;

const CRYPTO_MAJORS = new Set(['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE']);
const INDIA_INDICES = new Set([
  'NIFTY', 'NIFTY50', 'BANKNIFTY', 'NIFTYBANK', 'SENSEX', 'FINNIFTY',
  'MIDCPNIFTY'
  // INDIAVIX deliberately excluded: long VIX is a hedge against long
  // indices, not the same bet; it falls through to other:INDIAVIX.
]);

/**
 * Map a symbol / canonicalId / alias to its correlation cluster.
 * Accepts registry spellings: 'BTC/USDT', 'BTC-USDT-PERP', 'BINANCE:BTCUSDT.P',
 * 'XAU-USDT-PERP', 'NIFTY50-IDX', 'NSE:NIFTY', '^NSEI', ...
 * Unknown symbols are their own cluster: `other:<symbol as passed>`.
 */
export function correlationCluster(
  symbolOrCanonicalId: string | null | undefined
): CorrelationCluster {
  const raw = (symbolOrCanonicalId ?? '').trim();
  if (!raw) return 'other:UNKNOWN';
  let s = raw.toUpperCase();
  // CCXT pair form first (BTC/USDT, SOL/USDT:USDT): base is before '/'.
  if (s.includes('/')) s = s.split('/')[0];
  // Strip venue prefix (BINANCE:, NSE:, BSE:, OANDA:) and TV perp suffix.
  if (s.includes(':')) s = s.slice(s.lastIndexOf(':') + 1);
  if (s.endsWith('.P')) s = s.slice(0, -2);
  s = s.replace(/^\^/, '');
  if (s === 'NSEI') s = 'NIFTY50';
  if (s === 'NSEBANK') s = 'BANKNIFTY';
  if (s === 'BSESN') s = 'SENSEX';
  // Base asset: first segment before -, /, or a USDT/USD suffix.
  let base = s.split(/[-/]/)[0];
  if (base.endsWith('USDT')) base = base.slice(0, -4);
  else if (base.endsWith('USD') && base.length > 3) base = base.slice(0, -3);

  if (base === 'XAU' || base === 'GOLD') return 'gold';
  if (INDIA_INDICES.has(base) || INDIA_INDICES.has(s.replace(/[-/].*$/, ''))) {
    return 'india-indices';
  }
  if (CRYPTO_MAJORS.has(base)) return 'crypto-majors';
  return `other:${raw}`;
}

export interface OpenPositionLike {
  symbol: string;
  direction?: TradeDirection | null;
  /** Position.side vocabulary from types.ts. */
  side?: 'LONG' | 'SHORT' | null;
}

export interface CorrelationConflictResult {
  conflict: boolean;
  cluster: CorrelationCluster;
  conflictingSymbol?: string;
  reason: string;
}

/**
 * A second same-direction bet inside the same correlation cluster is
 * one bet at double size, not diversification: report a conflict.
 * Opposite-direction positions in the cluster are hedges/reductions,
 * not conflicts. Different `other:` symbols never conflict; the exact
 * same symbol same direction always does. Missing candidate
 * symbol/direction fails closed (conflict) — unknown exposure is not
 * confirmed-safe exposure.
 */
export function correlatedConflict(
  openPositions: OpenPositionLike[] | null | undefined,
  candidate: OpenPositionLike | null | undefined
): CorrelationConflictResult {
  if (!candidate || !candidate.symbol || !candidate.symbol.trim()) {
    return {
      conflict: true,
      cluster: 'other:UNKNOWN',
      reason: 'candidate symbol missing: correlation cannot be verified'
    };
  }
  const cluster = correlationCluster(candidate.symbol);
  const candidateDir = normalizeDirection(candidate.direction ?? candidate.side ?? null);
  if (!candidateDir) {
    return {
      conflict: true,
      cluster,
      reason: 'candidate direction missing: correlation cannot be verified'
    };
  }
  for (const pos of openPositions ?? []) {
    if (!pos || !pos.symbol) continue;
    const posCluster = correlationCluster(pos.symbol);
    const sameCluster =
      posCluster === cluster &&
      (!cluster.startsWith('other:') ||
        pos.symbol.trim().toUpperCase() === candidate.symbol.trim().toUpperCase());
    if (!sameCluster) continue;
    const posDir = normalizeDirection(pos.direction ?? pos.side ?? null);
    if (!posDir) {
      return {
        conflict: true,
        cluster,
        conflictingSymbol: pos.symbol,
        reason: `open position ${pos.symbol} in cluster ${cluster} has unknown direction: failing closed`
      };
    }
    if (posDir === candidateDir) {
      return {
        conflict: true,
        cluster,
        conflictingSymbol: pos.symbol,
        reason: `same-cluster same-direction exposure: ${pos.symbol} already ${posDir} in ${cluster}; a second ${candidateDir} is one bet at double size`
      };
    }
  }
  return {
    conflict: false,
    cluster,
    reason: `no same-direction exposure in cluster ${cluster}`
  };
}
