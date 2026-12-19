import { PerformanceAnalyticsEngine, PerformanceReport } from '../analytics/performanceEngine';
import { RiskConfig } from '../engine/riskManager';
import { MarketRegimeReport } from '../intelligence/marketRegime';
import {
  RejectedSetupRecord,
  SetupDiagnostics,
  StrategySettings,
  TradeRecord,
  TradeSignal
} from '../types';
import { BacktestResult } from '../types';

export interface ParameterRecommendation {
  parameter: string;
  currentValue: number | boolean;
  recommendedValue: number | boolean;
  rationale: string;
  withinHardRiskBounds: true;
}

export interface AiAnalystBriefing {
  generatedAt: number;
  mode: 'DETERMINISTIC' | 'HYBRID_LLM';
  marketSummary: string;
  entryExplanation: string;
  rejectionExplanation: string;
  recurringMistakes: string[];
  parameterRecommendations: ParameterRecommendation[];
  performanceSummary: PerformanceReport;
  llmNarrative?: string;
  disclaimer: string;
}

/**
 * Optional AI Trading Analyst layer.
 * Provides deterministic quantitative diagnostics out-of-the-box and optional LLM
 * narrative synthesis when GEMINI_API_KEY or OPENAI_API_KEY is configured.
 *
 * SECURITY / SAFETY INVARIANT:
 * Read-only advisor — NEVER executes trades, bypasses RiskManager, or overrides risk limits.
 */
export class AiTradingAnalyst {
  static explainSignal(symbol: string, signal: TradeSignal, diagnostics?: SetupDiagnostics | null): string {
    if (!signal) return `No active signal evaluated for ${symbol}.`;
    if (signal.type === 'HOLD') {
      const rejections = diagnostics?.rejectionReasons?.length
        ? diagnostics.rejectionReasons.join('; ')
        : signal.reason;
      return `HOLD on ${symbol} @ ${signal.price.toFixed(2)}: ${rejections}`;
    }

    const parts: string[] = [
      `${signal.type} on ${symbol} @ ${signal.price.toFixed(2)}`,
      `Reason: ${signal.reason}`
    ];
    if (diagnostics) {
      const checks: string[] = [];
      if (diagnostics.emaAligned) checks.push('EMA aligned');
      if (diagnostics.vwapReaction) checks.push(`VWAP reaction ($${diagnostics.vwap.toFixed(2)})`);
      if (diagnostics.liquiditySwept) checks.push(`Liquidity sweep (${diagnostics.sweepType})`);
      if (diagnostics.fvgDetected) checks.push('Unmitigated FVG');
      if (diagnostics.rvolConfirmed) checks.push(`RVOL ${diagnostics.rvolRatio ?? 1}x`);
      if (diagnostics.structureEvent && diagnostics.structureEvent !== 'NONE') checks.push(diagnostics.structureEvent);
      parts.push(`Confluence (${diagnostics.score}/100, uncalibrated heuristic): ${checks.join(', ') || 'Multi-factor trigger'}`);
    }
    if (signal.stopLoss && signal.takeProfit) {
      const risk = Math.abs(signal.price - signal.stopLoss);
      const reward = Math.abs(signal.takeProfit - signal.price);
      const rr = risk > 0 ? (reward / risk).toFixed(2) : 'N/A';
      parts.push(`Risk Plan: SL ${signal.stopLoss.toFixed(2)} | TP ${signal.takeProfit.toFixed(2)} (1:${rr} R:R)`);
    }
    return parts.join(' · ');
  }

  static explainRejections(rejections: RejectedSetupRecord[]): string {
    if (!rejections || rejections.length === 0) {
      return 'No recent rejected setups recorded.';
    }
    const counts = new Map<string, number>();
    for (const r of rejections.slice(0, 40)) {
      const key = r.reasons[0] || 'Filtered';
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const top = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([reason, n]) => `${n}x "${reason}"`);
    const latest = rejections[0];
    return `Recent rejections (${rejections.length}): Top blockers are ${top.join(', ')}. Latest: ${latest.symbol} ${latest.side} rejected (${latest.reasons.join('; ')}).`;
  }

  static summarizeMarket(symbol: string, regime?: MarketRegimeReport | null, diagnostics?: SetupDiagnostics | null): string {
    if (!regime) {
      return `${symbol}: Awaiting market regime classification.`;
    }
    const status = regime.tradeable ? 'TRADEABLE' : `BLOCKED (${regime.blockReasons.join('; ')})`;
    const vwapText = diagnostics ? ` · Session VWAP $${diagnostics.vwap.toFixed(2)}` : '';
    const vpText = diagnostics?.volumeProfile ? ` · VP POC $${diagnostics.volumeProfile.poc.toFixed(2)} [VAL $${diagnostics.volumeProfile.val.toFixed(2)} - VAH $${diagnostics.volumeProfile.vah.toFixed(2)}]` : '';
    return `${symbol} [${regime.session}] is in ${regime.regime} (${status}). ADX ${regime.adx}, ATR ${regime.atrPercent}% (${regime.atrPercentile}th pct), RVOL ${regime.rvol}x${vwapText}${vpText}.`;
  }

  static detectMistakesAndRecommendations(
    trades: TradeRecord[],
    report: PerformanceReport,
    settings: StrategySettings,
    riskConfig: RiskConfig
  ): { mistakes: string[]; recommendations: ParameterRecommendation[] } {
    const mistakes: string[] = [];
    const recommendations: ParameterRecommendation[] = [];

    if (trades.length < 5) {
      mistakes.push(`Small sample size (${trades.length} closed trades) — avoid overfitting parameter changes yet.`);
      return { mistakes, recommendations };
    }

    // 1. Fee drag vs gross profit check
    const totalCosts = report.totalFeesPaid + report.totalSlippageCost + report.totalSpreadCost;
    if (report.grossProfit > 0 && totalCosts > report.grossProfit * 0.35) {
      mistakes.push(`High transaction cost drag: fees+slippage+spread ($${totalCosts.toFixed(2)}) exceed 35% of gross profit ($${report.grossProfit.toFixed(2)}).`);
      const nextConf = Math.min(85, (settings.minSetupConfidence ?? 65) + 5);
      if (nextConf > (settings.minSetupConfidence ?? 65)) {
        recommendations.push({
          parameter: 'minSetupConfidence',
          currentValue: settings.minSetupConfidence ?? 65,
          recommendedValue: nextConf,
          rationale: 'Raise minimum entry confidence to cut marginal low-edge trades and reduce fee drag.',
          withinHardRiskBounds: true
        });
      }
    }

    // 2. Realized R:R check
    if (report.losingTrades >= 3 && report.realizedRiskReward < 1.5) {
      mistakes.push(`Realized R:R is ${report.realizedRiskReward.toFixed(2)}:1 (< 1.5:1) — winners are being cut too early relative to losers.`);
      if ((settings.trailingStopAtrMult ?? 1.8) < 2.2) {
        recommendations.push({
          parameter: 'trailingStopAtrMult',
          currentValue: settings.trailingStopAtrMult,
          recommendedValue: Number(Math.min(2.5, (settings.trailingStopAtrMult || 1.8) + 0.3).toFixed(1)),
          rationale: 'Widen ATR trailing multiplier slightly so trending winners are not stopped out prematurely.',
          withinHardRiskBounds: true
        });
      }
    }

    // 3. Chop / Overtrading check
    const quickReversals = trades.filter(t => t.pnl < 0 && t.exitReason.toLowerCase().includes('reversal')).length;
    if (quickReversals >= 2) {
      mistakes.push(`${quickReversals} losing trades closed on reversal signals — indicates whipsaw exposure or tight reversal thresholds.`);
    }

    // 4. Time-of-day underperformance
    const weakHours = Object.values(report.byHourUtc).filter(h => h.trades >= 3 && h.netPnl < 0 && h.winRate < 35);
    if (weakHours.length > 0) {
      mistakes.push(`Weak UTC hours detected: ${weakHours.map(h => `${h.trades} trades, ${h.winRate}% WR, $${h.netPnl})`).join(', ')}.`);
    }

    // 5. Consecutive losses & drawdown guard
    if (report.maxConsecutiveLosses >= riskConfig.maxConsecutiveLosses) {
      mistakes.push(`Reached ${report.maxConsecutiveLosses} consecutive losses; cooldown & daily limits prevented deeper tilt drawdown.`);
    }
    if (report.maxDrawdownPercent > 8 && riskConfig.riskPerTradePercent > 0.5) {
      recommendations.push({
        parameter: 'riskPerTradePercent',
        currentValue: riskConfig.riskPerTradePercent,
        recommendedValue: 0.5,
        rationale: 'Reduce risk per trade back to 0.5% baseline to compress max drawdown.',
        withinHardRiskBounds: true
      });
    }

    if (mistakes.length === 0) {
      mistakes.push('No major execution anomalies detected; current risk/reward and cost ratios are within healthy bounds.');
    }

    return { mistakes, recommendations };
  }

  static async generateBriefing(params: {
    symbol: string;
    signal: TradeSignal | null;
    diagnostics?: SetupDiagnostics | null;
    regime?: MarketRegimeReport | null;
    trades: TradeRecord[];
    rejections: RejectedSetupRecord[];
    initialBalance: number;
    settings: StrategySettings;
    riskConfig: RiskConfig;
    useLlm?: boolean;
  }): Promise<AiAnalystBriefing> {
    const perf = PerformanceAnalyticsEngine.analyze(params.trades, params.initialBalance);
    const marketSummary = this.summarizeMarket(params.symbol, params.regime, params.diagnostics);
    const entryExplanation = params.signal
      ? this.explainSignal(params.symbol, params.signal, params.diagnostics)
      : `No active signal on ${params.symbol}.`;
    const rejectionExplanation = this.explainRejections(params.rejections);
    const { mistakes, recommendations } = this.detectMistakesAndRecommendations(
      params.trades,
      perf,
      params.settings,
      params.riskConfig
    );

    let llmNarrative: string | undefined;
    let mode: AiAnalystBriefing['mode'] = 'DETERMINISTIC';

    if (params.useLlm !== false) {
      llmNarrative = await this.tryOptionalLlmSummary({
        symbol: params.symbol,
        marketSummary,
        entryExplanation,
        rejectionExplanation,
        mistakes,
        perf
      });
      if (llmNarrative) mode = 'HYBRID_LLM';
    }

    return {
      generatedAt: Date.now(),
      mode,
      marketSummary,
      entryExplanation,
      rejectionExplanation,
      recurringMistakes: mistakes,
      parameterRecommendations: recommendations,
      performanceSummary: perf,
      llmNarrative,
      disclaimer: 'Advisory only: AI Analyst cannot execute orders or override RiskManager rules.'
    };
  }

  private static async tryOptionalLlmSummary(ctx: {
    symbol: string;
    marketSummary: string;
    entryExplanation: string;
    rejectionExplanation: string;
    mistakes: string[];
    perf: PerformanceReport;
  }): Promise<string | undefined> {
    const geminiKey = process.env.GEMINI_API_KEY;
    const openaiKey = process.env.OPENAI_API_KEY;
    if (!geminiKey && !openaiKey) return undefined;

    const prompt = [
      `You are a concise senior quantitative trading analyst. Summarize the current state in 4 bullet points (no trade orders, advisory only):`,
      `Market: ${ctx.marketSummary}`,
      `Signal: ${ctx.entryExplanation}`,
      `Rejections: ${ctx.rejectionExplanation}`,
      `Stats: ${ctx.perf.totalTrades} trades, WR ${ctx.perf.winRate}%, PF ${ctx.perf.profitFactor}, Net $${ctx.perf.netPnl}, MaxDD ${ctx.perf.maxDrawdownPercent}%`,
      `Diagnostics: ${ctx.mistakes.join(' | ')}`
    ].join('\n');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      if (openaiKey) {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${openaiKey}` },
          body: JSON.stringify({
            model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
            messages: [{ role: 'user', content: prompt }],
            max_tokens: 260,
            temperature: 0.2
          }),
          signal: controller.signal
        });
        if (res.ok) {
          const data = (await res.json()) as any;
          return data?.choices?.[0]?.message?.content?.trim();
        }
      } else if (geminiKey) {
        const model = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
          signal: controller.signal
        });
        if (res.ok) {
          const data = (await res.json()) as any;
          return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        }
      }
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
    return undefined;
  }
}
