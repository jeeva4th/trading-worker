import fs from 'fs';
import path from 'path';
import { AssetPredictor, DEFAULT_PREDICTION_ASSETS, MarketPredictionReport } from '../intelligence/assetPredictor';
import { writeJsonAtomic } from '../utils/logger';
import { escapeTelegramHtml, TelegramNotifier } from './telegram';

export interface MarketSessionSchedule {
  id: 'INDIA_NSE_BSE' | 'LONDON_EU' | 'US_NYSE_NASDAQ' | 'CRYPTO_GLOBAL_DAILY';
  label: string;
  timeZone: string;
  openHour: number;
  openMinute: number;
  weekdaysOnly: boolean;
  assets: string[];
  enabled: boolean;
}

export interface MarketOpenNotifierConfig {
  enabled: boolean;
  leadMinutes: number; // Notify N minutes before market open (default 20)
  sessions: MarketSessionSchedule[];
}

export interface PreMarketAlertRecord {
  sessionId: string;
  sessionLabel: string;
  localDate: string;
  sentAt: number;
  telegramSent: boolean;
  telegramReason: string;
  minutesBeforeOpen: number;
  macroRegime: string;
  predictionCount: number;
  topBullish: string[];
  topBearish: string[];
  previewHtml: string;
  report: MarketPredictionReport;
}

export interface SessionWindowStatus {
  session: MarketSessionSchedule;
  localDate: string;
  localTime: string;
  weekday: string;
  isTradingDay: boolean;
  minutesUntilOpen: number; // >0 means before open today, <=0 means already opened today
  inPreMarketWindow: boolean;
  alreadyNotifiedToday: boolean;
}

export const DEFAULT_MARKET_SESSIONS: MarketSessionSchedule[] = [
  {
    id: 'INDIA_NSE_BSE',
    label: 'India NSE / BSE Open (09:15 IST)',
    timeZone: 'Asia/Kolkata',
    openHour: 9,
    openMinute: 15,
    weekdaysOnly: true,
    assets: ['NIFTY50', 'BANKNIFTY', 'SENSEX', 'XAU/USD'],
    enabled: true
  },
  {
    id: 'LONDON_EU',
    label: 'London / EU Session Open (08:00 London)',
    timeZone: 'Europe/London',
    openHour: 8,
    openMinute: 0,
    weekdaysOnly: true,
    assets: ['XAU/USD', 'BTC/USDT', 'ETH/USDT'],
    enabled: true
  },
  {
    id: 'US_NYSE_NASDAQ',
    label: 'US NYSE / NASDAQ Open (09:30 NY)',
    timeZone: 'America/New_York',
    openHour: 9,
    openMinute: 30,
    weekdaysOnly: true,
    assets: ['XAU/USD', 'BTC/USDT', 'ETH/USDT', 'SOL/USDT'],
    enabled: true
  },
  {
    id: 'CRYPTO_GLOBAL_DAILY',
    label: 'Crypto Global Daily Open (00:00 UTC)',
    timeZone: 'UTC',
    openHour: 0,
    openMinute: 0,
    weekdaysOnly: false,
    assets: ['BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'XAU/USD'],
    enabled: false
  }
];

function getLocalParts(now: Date, timeZone: string): {
  localDate: string;
  localTime: string;
  weekday: string;
  hour: number;
  minute: number;
} {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const parts = formatter.formatToParts(now);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const rawHour = Number(map.hour ?? 0);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(map.minute ?? 0);
  const localDate = `${map.year}-${map.month}-${map.day}`;
  const localTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return {
    localDate,
    localTime,
    weekday: map.weekday || 'Mon',
    hour,
    minute
  };
}

export function evaluateSessionWindow(
  session: MarketSessionSchedule,
  now: Date,
  leadMinutes: number,
  sentKeys: Set<string>
): SessionWindowStatus {
  const { localDate, localTime, weekday, hour, minute } = getLocalParts(now, session.timeZone);
  const isWeekend = weekday === 'Sat' || weekday === 'Sun';
  const isTradingDay = session.weekdaysOnly ? !isWeekend : true;

  const openMinutes = session.openHour * 60 + session.openMinute;
  const currentMinutes = hour * 60 + minute;
  let minutesUntilOpen = openMinutes - currentMinutes;

  // Handle midnight open (00:00 UTC) when current time is 23:xx
  if (openMinutes === 0 && currentMinutes >= 23 * 60) {
    minutesUntilOpen = 24 * 60 - currentMinutes;
  }

  const dedupeKey = `${session.id}:${localDate}`;
  const alreadyNotifiedToday = sentKeys.has(dedupeKey);
  const inPreMarketWindow =
    session.enabled &&
    isTradingDay &&
    minutesUntilOpen > 0 &&
    minutesUntilOpen <= leadMinutes;

  return {
    session,
    localDate,
    localTime,
    weekday,
    isTradingDay,
    minutesUntilOpen,
    inPreMarketWindow,
    alreadyNotifiedToday
  };
}

export function formatPreMarketTelegramHtml(
  sessionLabel: string,
  minutesUntilOpen: number,
  report: MarketPredictionReport
): string {
  const dirIcon = (d: string) => (d === 'BULLISH' ? '🟢' : d === 'BEARISH' ? '🔴' : '⚪');
  const timingText = minutesUntilOpen > 0
    ? `Opens in <b>${minutesUntilOpen} min</b>`
    : `On-Demand Pre-Market Briefing`;

  const assetLines = report.predictions.map(p => {
    const priceStr = p.currentPrice != null ? `${p.currentPrice}` : 'N/A';
    const targetStr = p.targetPrice != null ? ` → Target <b>${p.targetPrice}</b>` : '';
    const moveStr = p.expectedMovePct !== 0 ? ` (${p.expectedMovePct > 0 ? '+' : ''}${p.expectedMovePct}%)` : '';
    return [
      `${dirIcon(p.direction)} <b>${escapeTelegramHtml(p.symbol)}</b>: <b>${p.direction}</b> · ${p.confidence}% conf · Action <b>${p.action}</b>${moveStr}`,
      `   Price: ${priceStr}${targetStr} · Intl ${p.internationalNews.bias} (${p.internationalNews.score}) / Local ${p.localNews.bias} (${p.localNews.score})`
    ].join('\n');
  });

  const intlDriver = report.internationalSummary.topDrivers[0] || 'No major international catalyst';
  const localDriver = report.localSummary.topDrivers[0] || 'No major local catalyst';

  return [
    `🔔 <b>PRE-MARKET AGENT PREDICTION</b>`,
    `🏛️ <b>${escapeTelegramHtml(sessionLabel)}</b> · ${timingText}`,
    ``,
    `🌐 <b>International News:</b> ${report.internationalSummary.bias} (${report.internationalSummary.score})`,
    `• <i>${escapeTelegramHtml(intlDriver)}</i>`,
    `🇮🇳 <b>Local / Regional News:</b> ${report.localSummary.bias} (${report.localSummary.score})`,
    `• <i>${escapeTelegramHtml(localDriver)}</i>`,
    ``,
    `📊 <b>Macro Regime:</b> ${escapeTelegramHtml(report.macroRegime)}`,
    `🤖 <b>Multi-Agent Asset Predictions:</b>`,
    ...assetLines
  ].join('\n');
}

export class MarketOpenNotifier {
  private predictor: AssetPredictor;
  private telegram: TelegramNotifier;
  private configPath: string;
  private statePath: string;
  private config: MarketOpenNotifierConfig;
  private sentKeys = new Set<string>();
  private recentAlerts: PreMarketAlertRecord[] = [];
  private timer: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(
    predictor: AssetPredictor,
    telegram: TelegramNotifier,
    dataDir = path.join(process.cwd(), 'data')
  ) {
    this.predictor = predictor;
    this.telegram = telegram;
    this.configPath = path.join(dataDir, 'market_open_config.json');
    this.statePath = path.join(dataDir, 'market_open_sent.json');
    this.config = this.loadConfig();
    this.loadState();
  }

  private loadConfig(): MarketOpenNotifierConfig {
    const defaults: MarketOpenNotifierConfig = {
      enabled: true,
      leadMinutes: 20,
      sessions: DEFAULT_MARKET_SESSIONS.map(s => ({ ...s, assets: [...s.assets] }))
    };
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<MarketOpenNotifierConfig>;
        return {
          enabled: raw.enabled ?? defaults.enabled,
          leadMinutes: Math.max(5, Math.min(120, Number(raw.leadMinutes ?? defaults.leadMinutes))),
          sessions: Array.isArray(raw.sessions) && raw.sessions.length > 0 ? raw.sessions : defaults.sessions
        };
      }
    } catch {
      // Ignore corrupt config
    }
    return defaults;
  }

  private saveConfig() {
    try {
      writeJsonAtomic(this.configPath, this.config);
    } catch {
      // Non-fatal
    }
  }

  private loadState() {
    try {
      if (fs.existsSync(this.statePath)) {
        const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf-8')) as {
          sentKeys?: string[];
          recentAlerts?: PreMarketAlertRecord[];
        };
        this.sentKeys = new Set(Array.isArray(raw.sentKeys) ? raw.sentKeys.slice(-100) : []);
        this.recentAlerts = Array.isArray(raw.recentAlerts) ? raw.recentAlerts.slice(0, 12) : [];
      }
    } catch {
      this.sentKeys = new Set();
      this.recentAlerts = [];
    }
  }

  private saveState() {
    try {
      writeJsonAtomic(this.statePath, {
        sentKeys: Array.from(this.sentKeys).slice(-100),
        recentAlerts: this.recentAlerts.slice(0, 12)
      });
    } catch {
      // Non-fatal
    }
  }

  configure(partial: Partial<MarketOpenNotifierConfig>): MarketOpenNotifierConfig {
    if (typeof partial.enabled === 'boolean') this.config.enabled = partial.enabled;
    if (partial.leadMinutes != null && Number.isFinite(Number(partial.leadMinutes))) {
      this.config.leadMinutes = Math.max(5, Math.min(120, Number(partial.leadMinutes)));
    }
    if (Array.isArray(partial.sessions) && partial.sessions.length > 0) {
      this.config.sessions = partial.sessions;
    }
    this.saveConfig();
    return this.getConfig();
  }

  getConfig(): MarketOpenNotifierConfig {
    return {
      ...this.config,
      sessions: this.config.sessions.map(s => ({ ...s, assets: [...s.assets] }))
    };
  }

  getStatus(now = new Date()) {
    const sessions = this.config.sessions.map(s =>
      evaluateSessionWindow(s, now, this.config.leadMinutes, this.sentKeys)
    );
    return {
      enabled: this.config.enabled,
      leadMinutes: this.config.leadMinutes,
      schedulerRunning: Boolean(this.timer),
      sessions,
      recentAlerts: this.recentAlerts
    };
  }

  async checkAndNotify(now = new Date()): Promise<PreMarketAlertRecord[]> {
    if (!this.config.enabled || this.checking) return [];
    this.checking = true;
    const triggered: PreMarketAlertRecord[] = [];
    try {
      for (const session of this.config.sessions) {
        const status = evaluateSessionWindow(session, now, this.config.leadMinutes, this.sentKeys);
        if (!status.inPreMarketWindow || status.alreadyNotifiedToday) continue;

        const record = await this.dispatchForSession(session, status.localDate, status.minutesUntilOpen, false);
        this.sentKeys.add(`${session.id}:${status.localDate}`);
        this.recentAlerts.unshift(record);
        this.recentAlerts = this.recentAlerts.slice(0, 12);
        triggered.push(record);
      }
      if (triggered.length > 0) {
        this.saveState();
      }
      return triggered;
    } finally {
      this.checking = false;
    }
  }

  async triggerManual(
    sessionId?: string,
    customSymbols?: string[],
    force = true
  ): Promise<PreMarketAlertRecord> {
    const session =
      this.config.sessions.find(s => s.id === sessionId) ||
      this.config.sessions[0];
    const effectiveSession: MarketSessionSchedule = customSymbols && customSymbols.length > 0
      ? { ...session, assets: customSymbols }
      : session;

    const status = evaluateSessionWindow(effectiveSession, new Date(), this.config.leadMinutes, this.sentKeys);
    const record = await this.dispatchForSession(
      effectiveSession,
      status.localDate,
      Math.max(0, status.minutesUntilOpen),
      force
    );
    this.recentAlerts.unshift(record);
    this.recentAlerts = this.recentAlerts.slice(0, 12);
    this.saveState();
    return record;
  }

  private async dispatchForSession(
    session: MarketSessionSchedule,
    localDate: string,
    minutesBeforeOpen: number,
    forceTelegram: boolean
  ): Promise<PreMarketAlertRecord> {
    const symbols = session.assets.length > 0 ? session.assets : DEFAULT_PREDICTION_ASSETS;
    const report = await this.predictor.predictBatch(symbols, '1h', { refreshNews: true });
    const html = formatPreMarketTelegramHtml(session.label, minutesBeforeOpen, report);
    const delivery = await this.telegram.sendHtmlNotification(html, forceTelegram);

    return {
      sessionId: session.id,
      sessionLabel: session.label,
      localDate,
      sentAt: Date.now(),
      telegramSent: delivery.sent,
      telegramReason: delivery.reason,
      minutesBeforeOpen,
      macroRegime: report.macroRegime,
      predictionCount: report.predictions.length,
      topBullish: report.topBullish,
      topBearish: report.topBearish,
      previewHtml: html,
      report
    };
  }

  startScheduler(intervalMs = 60_000) {
    if (this.timer) return;
    void this.checkAndNotify();
    this.timer = setInterval(() => {
      void this.checkAndNotify();
    }, intervalMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  stopScheduler() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
