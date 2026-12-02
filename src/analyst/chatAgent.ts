import { ExchangeConnector } from '../connectors/exchange';
import { PaperTrader } from '../engine/paperTrader';
import { EconomicNewsEngine } from '../news';
import { AiConfigStore } from './aiConfig';
import { AutonomousResearchToolbox, ChatResearchContext, ChatToolTrace } from './chatTools';
import { ConversationMemoryManager, ParsedUserIntent, parseUserIntent } from './nluMemory';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatAgentRequest {
  message: string;
  symbol?: string;
  timeframe?: string;
  sessionId?: string;
  history?: ChatTurn[];
}

export interface ChatQuickMetrics {
  symbol: string;
  timeframe: string;
  exchangeHint?: string;
  dataAvailable?: boolean;
  isStale?: boolean;
  lastTimestamp?: number | null;
  price: number;
  action: string;
  verdict: string;
  consensusScore: number;
  regime: string;
  rsi: number;
  adx: number;
  rvol: number;
  vwap: number;
  kalmanZScore: number;
  suggestedEntry?: number;
  suggestedStopLoss?: number;
  suggestedTakeProfit?: number;
  patternCount: number;
  topPatterns: Array<{ name: string; bias: string; confidence: number; status: string }>;
  mtfMatrix: Array<{ timeframe: string; bias: string; rsi: number; adx: number }>;
  councilVotes: Array<{ agent: string; vote: string; confidence: number; reason: string }>;
  watchlistTopPicks?: Array<{ symbol: string; action: string; score: number; verdict: string; price: number; topPattern: string }>;
}

export interface ChatAgentResponse {
  reply: string;
  mode: 'QUANT_AGENT' | 'HYBRID_LLM_AGENT';
  providerLabel?: string;
  thinkingSteps: string[];
  symbol: string;
  timeframe: string;
  toolsUsed: ChatToolTrace[];
  quickMetrics: ChatQuickMetrics;
  citations: Array<{ title: string; source: string; publishedAt: string }>;
  followUps: string[];
  generatedAt: number;
}

export type ChatStreamEvent =
  | { type: 'status'; detail: string }
  | { type: 'tools'; toolsUsed: ChatToolTrace[]; thinkingSteps: string[]; quickMetrics: ChatQuickMetrics }
  | { type: 'chunk'; text: string }
  | { type: 'done'; response: ChatAgentResponse }
  | { type: 'error'; error: string };

function fmt(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'N/A';
  if (Math.abs(n) < 5) return n.toFixed(4);
  return n.toFixed(2);
}

/**
 * Intelligent Financial Market Intelligence Assistant.
 * Separates NLU/Memory (nluMemory.ts), Autonomous Tooling (chatTools.ts),
 * and Grounded Reasoning & Response Generation (chatAgent.ts).
 */
export class QuantChatAgent {
  private memory = new ConversationMemoryManager();
  private toolbox: AutonomousResearchToolbox;

  constructor(
    private exchange: ExchangeConnector,
    private paperTrader: PaperTrader,
    private newsEngine: EconomicNewsEngine,
    private aiConfigStore: AiConfigStore
  ) {
    this.toolbox = new AutonomousResearchToolbox(exchange, paperTrader, newsEngine);
  }

  async ask(req: ChatAgentRequest): Promise<ChatAgentResponse> {
    return this.askStream(req);
  }

  async respond(req: ChatAgentRequest): Promise<ChatAgentResponse> {
    return this.askStream(req);
  }

  async askStream(req: ChatAgentRequest, onEvent?: (ev: ChatStreamEvent) => void): Promise<ChatAgentResponse> {
    const history = Array.isArray(req.history) ? req.history : [];
    const sessionId = req.sessionId || 'default';
    const workerState = this.paperTrader.getState();
    const mem = this.memory.getOrCreate(sessionId, req.symbol || workerState.symbol || 'XAU/USD', req.timeframe || workerState.timeframe || '15m');

    onEvent?.({ type: 'status', detail: 'Understanding intent & resolving conversation context...' });
    const intent = parseUserIntent(
      req.message || '',
      req.symbol || workerState.symbol || 'XAU/USD',
      req.timeframe || workerState.timeframe || '15m',
      history,
      mem
    );

    this.memory.update(sessionId, {
      activeSymbol: intent.primaryAsset.symbol,
      activeTimeframe: intent.timeframe,
      lastIntent: intent.askedFullAnalysis ? 'ANALYSIS' : intent.askedAgentsStatus ? 'AGENTS' : 'QUERY'
    });

    onEvent?.({ type: 'status', detail: `Running autonomous market & system tools for ${intent.primaryAsset.symbol} (${intent.timeframe})...` });
    const research = await this.toolbox.gather(intent);

    const quickMetrics = this.buildQuickMetrics(research);
    onEvent?.({
      type: 'tools',
      toolsUsed: research.toolsUsed,
      thinkingSteps: research.thinkingSteps,
      quickMetrics
    });

    const citations = (research.macroNews?.headlines || []).slice(0, 4).map(h => ({
      title: h.title,
      source: h.source,
      publishedAt: new Date(h.publishedAt).toISOString()
    }));

    const llmOut = await this.tryHybridLlm(req.message, intent, research, history);
    const reply = llmOut?.text || this.buildDeterministicResponse(intent, research);
    const mode: ChatAgentResponse['mode'] = llmOut ? 'HYBRID_LLM_AGENT' : 'QUANT_AGENT';

    if (onEvent) {
      // Stream reply cleanly in natural chunks for responsive UX
      const parts = reply.match(/.{1,120}(\s|$)|\S+/g) || [reply];
      for (const p of parts) {
        onEvent({ type: 'chunk', text: p });
      }
    }

    const followUps = this.buildFollowUps(intent, research);
    const response: ChatAgentResponse = {
      reply,
      mode,
      providerLabel: llmOut?.providerLabel || 'AetherQuant Intelligence Engine',
      thinkingSteps: research.thinkingSteps,
      symbol: research.primary.symbol,
      timeframe: research.primary.timeframe,
      toolsUsed: research.toolsUsed,
      quickMetrics,
      citations,
      followUps,
      generatedAt: Date.now()
    };

    onEvent?.({ type: 'done', response });
    return response;
  }

  private buildQuickMetrics(r: ChatResearchContext): ChatQuickMetrics {
    const p = r.primary;
    const ctx = p.context;
    const c = p.council;
    const diag = c?.signal.diagnostics;
    return {
      symbol: p.symbol,
      timeframe: p.timeframe,
      exchangeHint: p.exchangeHint,
      dataAvailable: p.dataAvailable,
      isStale: p.isStale,
      lastTimestamp: p.lastTimestamp,
      price: p.price,
      action: c?.action || 'HOLD',
      verdict: c?.verdict || 'DANGER',
      consensusScore: c?.consensusScore ?? 0,
      regime: c?.regime.detailedRegime || 'UNAVAILABLE',
      rsi: Number((ctx?.rsi ?? 50).toFixed(1)),
      adx: Number((ctx?.adx ?? 0).toFixed(1)),
      rvol: Number((ctx?.rvol ?? 0).toFixed(2)),
      vwap: Number((ctx?.vwap ?? 0).toFixed(4)),
      kalmanZScore: c?.kalmanZScore ?? 0,
      suggestedEntry: diag?.suggestedEntry,
      suggestedStopLoss: diag?.suggestedStopLoss,
      suggestedTakeProfit: diag?.suggestedTakeProfit,
      patternCount: p.patterns?.patterns.length ?? 0,
      topPatterns: (p.patterns?.patterns || []).slice(0, 5).map(pt => ({
        name: pt.name,
        bias: pt.bias,
        confidence: pt.confidence,
        status: pt.status
      })),
      mtfMatrix: p.mtfMatrix,
      councilVotes: (c?.votes || []).map(v => ({
        agent: v.agent,
        vote: v.vote,
        confidence: v.confidence,
        reason: v.reason
      })),
      watchlistTopPicks: r.watchlistPicks.slice(0, 4).map(w => ({
        symbol: w.symbol,
        action: w.action,
        score: w.score,
        verdict: w.verdict,
        price: w.price,
        topPattern: w.regime
      }))
    };
  }

  private buildDeterministicResponse(intent: ParsedUserIntent, r: ChatResearchContext): string {
    if (intent.isGreeting) {
      return `Hello! I am the **AetherQuant Financial Market Intelligence Assistant**. Currently tracking **${r.primary.symbol} (${r.primary.timeframe})**${r.primary.dataAvailable ? ` @ **$${fmt(r.primary.price)}** (${r.primary.council?.regime.detailedRegime})` : ''}. Ask me in your own words to analyze any asset, explain what the 6 agents are doing, review trade performance/learning, or check macro news.`;
    }

    const lines: string[] = [];
    const p = r.primary;
    const c = p.council;
    const ctx = p.context;

    // 0. Direct NLU Handlers: Custom Risk Math, Price Target Scenarios, Trap Check, Recent Price Action
    const lowerMsg = intent.rawMessage.toLowerCase();
    if (intent.customRiskPct !== null && intent.customCapitalUsd !== null) {
      const riskUsd = (intent.customCapitalUsd * intent.customRiskPct) / 100;
      const stopDist = ctx?.atr ? Math.max(ctx.atr * 1.8, p.price * 0.005) : p.price * 0.015;
      const qty = stopDist > 0 ? riskUsd / stopDist : 0;
      lines.push(`### Position Sizing & Risk Calculation (${p.symbol})`);
      lines.push(`- Risking **${intent.customRiskPct}%** on **$${intent.customCapitalUsd.toFixed(2)}** = **$${riskUsd.toFixed(2)}** max loss.`);
      lines.push(`- At current price **$${fmt(p.price)}** with structural stop distance **$${fmt(stopDist)}**, position size = **${qty.toFixed(4)} units** (Notional $${(qty * p.price).toFixed(2)}).`);
      lines.push('');
    }

    const priceNumMatch = lowerMsg.match(/\b(?:breaks?|above|below|hits?|at|reach(?:es)?)\s+\$?(\d+(?:\.\d+)?)\b/);
    if (priceNumMatch) {
      const targetPx = Number(priceNumMatch[1]);
      const diffPct = p.price > 0 ? ((targetPx - p.price) / p.price) * 100 : 0;
      lines.push(`### Scenario Analysis @ $${targetPx.toFixed(2)} (${p.symbol})`);
      lines.push(`- **$${targetPx.toFixed(2)}** is **${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(2)}%** from current spot **$${fmt(p.price)}**${ctx ? ` (BSL $${fmt(ctx.sweeps.buySideLiquidity)}, SSL $${fmt(ctx.sweeps.sellSideLiquidity)})` : ''}.`);
      lines.push(`- ${targetPx > p.price ? 'A decisive candle close above' : 'A decisive breakdown below'} **$${targetPx.toFixed(2)}** with RVOL >= 1.15x would confirm directional expansion.`);
      lines.push('');
    }

    if (/\b(trap|fakeout|bull\s*trap|bear\s*trap)\b/i.test(lowerMsg) && ctx) {
      const hasTrap = ctx.sweeps.falseBreakoutUp || ctx.sweeps.falseBreakoutDown;
      lines.push(`### Liquidity Trap & Fakeout Check (${p.symbol})`);
      lines.push(hasTrap
        ? `- **Active trap warning:** ${ctx.sweeps.falseBreakoutUp ? 'False upside breakout (BSL rejection)' : 'False downside breakout (SSL reclaim)'} detected on ${p.timeframe}.`
        : `- **No active trap confirmed** on ${p.timeframe} (BSL $${fmt(ctx.sweeps.buySideLiquidity)}, SSL $${fmt(ctx.sweeps.sellSideLiquidity)}), though watch for wick rejections if RVOL < 1.0x.`);
      lines.push('');
    }

    if (/\b(last\s+\d*\s*candles?|what\s+happened|price\s*action)\b/i.test(lowerMsg) && ctx) {
      lines.push(`### Recent Price Action — ${p.symbol} (${p.timeframe})`);
      lines.push(`- Last closed bar: Open $${fmt(ctx.current.open)} -> Close $${fmt(ctx.current.close)} (${ctx.current.close >= ctx.current.open ? 'Bullish' : 'Bearish'}), High $${fmt(ctx.current.high)}, Low $${fmt(ctx.current.low)} · Momentum RSI ${ctx.rsi.toFixed(1)}, ADX ${ctx.adx.toFixed(1)}.`);
      lines.push('');
    }

    if (/\b(shuld|should)\s+i\s+(buy|sell)\b/i.test(lowerMsg) && c) {
      const wantBuy = /\bbuy\b/i.test(lowerMsg);
      if (wantBuy) {
        lines.push(c.action === 'BUY'
          ? `**BUY Signal Active** on ${p.symbol} (${p.timeframe}) — ${c.summary}`
          : `**Hold off on buying** ${p.symbol} (${p.timeframe}) right now: Council verdict is **${c.action === 'HOLD' ? 'WAIT' : c.action}** (${c.consensusScore}/100, ${c.verdict}). ${c.vetoReasons[0] || c.summary}`);
      } else {
        lines.push(c.action === 'SELL'
          ? `**SELL Signal Active** on ${p.symbol} (${p.timeframe}) — ${c.summary}`
          : `**Hold off on selling** ${p.symbol} (${p.timeframe}) right now: Council verdict is **${c.action === 'HOLD' ? 'WAIT' : c.action}** (${c.consensusScore}/100, ${c.verdict}). ${c.vetoReasons[0] || c.summary}`);
      }
      lines.push('');
    }

    if (/^why\b/i.test(lowerMsg) && c) {
      lines.push(`### Why ${p.symbol} (${p.timeframe}) is ${c.action === 'HOLD' ? 'WAIT' : c.action}`);
      lines.push(`- ${c.summary}`);
      if (c.vetoReasons.length > 0) lines.push(`- **Blocking Reasons:** ${c.vetoReasons.join(' | ')}`);
      lines.push('');
    }

    // 1. F&O / Missing Data Disclosure (Mandatory Accuracy Rule)
    if (intent.askedFno) {
      lines.push(`### Futures & Options Data Notice (${p.symbol})`);
      lines.push(`- **Live Options Chain / Open Interest / PCR / Implied Volatility** feeds are **not connected** in the current exchange connectors (\`${p.exchangeHint}\`). I will not invent OI, PCR, or IV numbers.`);
      if (p.dataAvailable) {
        lines.push(`- Spot/Futures price data **is available** for **${p.symbol}** (${p.timeframe}) @ **$${fmt(p.price)}** as of \`${new Date(p.lastTimestamp!).toISOString()}\`.`);
      }
      lines.push('');
    }

    // 2. Best Asset / Opportunity Scan
    if (intent.askedBestAsset) {
      lines.push(`### Top Market Opportunities (${intent.timeframe})`);
      if (r.watchlistPicks.length === 0) {
        lines.push('No watchlist assets returned sufficient live candles.');
      } else {
        lines.push('| Asset | Price | Regime | Decision | Score | Verdict |');
        lines.push('| --- | --- | --- | --- | --- | --- |');
        for (const w of r.watchlistPicks) {
          lines.push(`| **${w.symbol}** | $${fmt(w.price)} | ${w.regime} | **${w.action === 'HOLD' ? 'WAIT' : w.action}** | ${w.score}/100 | ${w.verdict} |`);
        }
      }
      lines.push('');
    }

    // 3. All 6 Agents Status
    if (intent.askedAgentsStatus && c) {
      lines.push(`### 6-Agent Council Status — ${p.symbol} (${p.timeframe})`);
      lines.push(`**Final Decision:** \`${c.action === 'HOLD' ? 'WAIT' : c.action}\` · **Consensus:** ${c.consensusScore}/100 (${c.verdict}) · **Regime:** \`${c.regime.detailedRegime}\` -> \`${c.strategyProfile}\``);
      lines.push('');
      lines.push('| Agent | Vote | Confidence | Reasoning |');
      lines.push('| --- | --- | --- | --- |');
      for (const v of c.votes) {
        lines.push(`| **${v.agent}** | ${v.veto ? 'VETO' : v.vote === 'HOLD' ? 'WAIT' : v.vote} | ${v.confidence}% | ${v.reason} |`);
      }
      lines.push('');
    }

    // 4. Why Bot Entered / Rejected / Sold
    if (intent.askedWhyDecision) {
      lines.push(`### System Decision & Rejection Audit`);
      if (c) {
        lines.push(`- **Current ${p.symbol} (${p.timeframe}) Verdict:** \`${c.action === 'HOLD' ? 'WAIT' : c.action}\` — ${c.summary}`);
        if (c.vetoReasons.length > 0) {
          lines.push(`- **Active Vetoes / Blocks:** ${c.vetoReasons.join(' | ')}`);
        }
      }
      const recentRej = (r.workerState.rejectedSetups || []).slice(0, 3);
      if (recentRej.length > 0) {
        lines.push('- **Recent Rejected Setups:**');
        for (const rej of recentRej) {
          lines.push(`  - \`${rej.symbol} ${rej.timeframe}\` (${rej.side} @ $${fmt(rej.price)}, Score ${rej.score}): ${rej.reasons[0]}`);
        }
      }
      const recentTrades = (r.workerState.trades || []).slice(0, 3);
      if (recentTrades.length > 0) {
        lines.push('- **Most Recent Closed Trades:**');
        for (const t of recentTrades) {
          lines.push(`  - \`${t.symbol} ${t.type}\` Entry $${fmt(t.entryPrice)} -> Exit $${fmt(t.exitPrice)} | **PnL:** $${t.pnl.toFixed(2)} (${t.rMultiple ?? 0}R) — *${t.exitReason}*`);
        }
      }
      lines.push('');
    }

    // 5. Why Losing Money / Expectancy / Learning History / Portfolio
    if (intent.askedWhyLosing || intent.askedStrategyExpectancy || intent.askedLearningHistory || intent.askedPortfolio) {
      const perf = r.performance;
      const lc = r.learningState;
      lines.push(`### Trading System Performance & Learning Intelligence`);
      lines.push(`- **Portfolio:** Equity **$${r.workerState.equity.toFixed(2)}** · Cash **$${r.workerState.cashBalance.toFixed(2)}** · Open Positions: **${r.workerState.positions.length}** · Net PnL: **$${perf.netPnl.toFixed(2)}**`);
      lines.push(`- **Statistics (${perf.totalTrades} trades):** Win Rate **${perf.winRate}%** · Profit Factor **${perf.profitFactor}** · Expectancy **$${perf.expectancy}/trade** · Avg Win **$${perf.avgWinningTrade}** vs Avg Loss **$${perf.avgLosingTrade}** (Realized R:R **${perf.realizedRiskReward}:1**) · Fees+Slippage **$${(perf.totalFeesPaid + perf.totalSlippageCost + perf.totalSpreadCost).toFixed(2)}**`);
      if (perf.byStrategy.length > 0) {
        lines.push(`- **Strategy Expectancy:** ${perf.byStrategy.map(s => `\`${s.strategyId}\` (${s.trades}t, WR ${s.winRate}%, PF ${s.profitFactor}, Net $${s.netPnl})`).join(' | ')}`);
      }
      if (lc.agentProfiles.length > 0) {
        const sorted = [...lc.agentProfiles].sort((a, b) => a.intelligenceScore - b.intelligenceScore);
        lines.push(`- **Agent Intelligence (${lc.totalTradesObserved} learned trades):** Lowest IQ: **${sorted[0].agent}** (${sorted[0].intelligenceScore}/100, Acc ${sorted[0].directionalAccuracy}%, PnL $${sorted[0].netPnlContribution}) · Champion: \`${lc.champion.versionId}\``);
      }
      if (lc.recentMistakes.length > 0) {
        lines.push(`- **Latest Mistake Diagnosis:** \`${lc.recentMistakes[0].mistakeClass}\` on ${lc.recentMistakes[0].symbol} — ${lc.recentMistakes[0].diagnosis}`);
      }
      lines.push('');
    }

    // 6. Focused Liquidity / Levels / Patterns / News or Full 9-Section Market Analysis
    if (!p.dataAvailable) {
      lines.push(`### Data Availability Notice — ${p.symbol} (${p.timeframe})`);
      lines.push(`Live/historical candle data for **${p.symbol}** (${p.exchangeHint}) is currently **unavailable** (${p.dataError}). I cannot fabricate prices or chart levels without verified market data.`);
      return lines.join('\n');
    }

    if ((intent.askedFullAnalysis || (!intent.askedAgentsStatus && !intent.askedWhyDecision && !intent.askedBestAsset && !intent.askedWhyLosing && !intent.askedLearningHistory && !intent.askedPortfolio && !intent.askedStrategyExpectancy)) && ctx && c) {
      const tsStr = p.lastTimestamp ? new Date(p.lastTimestamp).toISOString() : 'N/A';
      const diag = c.signal.diagnostics;
      const bullScen = ctx.sr.resistanceLevels[0]
        ? `Hold above VWAP ($${fmt(ctx.vwap)}) and reclaim $${fmt(ctx.sr.resistanceLevels[0])} with RVOL >= 1.15x.`
        : `Hold above EMA20 ($${fmt(ctx.ema20)}) and break BSL ($${fmt(ctx.sweeps.buySideLiquidity)}).`;
      const bearScen = ctx.sr.supportLevels[0]
        ? `Lose VWAP ($${fmt(ctx.vwap)}) and break support $${fmt(ctx.sr.supportLevels[0])} toward SSL ($${fmt(ctx.sweeps.sellSideLiquidity)}).`
        : `Reject at BSL ($${fmt(ctx.sweeps.buySideLiquidity)}) and break below EMA20 ($${fmt(ctx.ema20)}).`;

      lines.push(`### ${p.symbol} (${p.timeframe}) — Market Intelligence Report`);
      lines.push(`- **Current Market Situation:** Trading at **$${fmt(p.price)}** (${p.change24hPct >= 0 ? '+' : ''}${p.change24hPct}% 24-bar) on \`${p.exchangeHint}\` · Timestamp: \`${tsStr}\`${p.isStale ? ' *(Historical/Stale)*' : ' *(Live)*'}`);
      lines.push(`- **Trend:** \`${c.regime.detailedRegime}\` (ADX ${ctx.adx.toFixed(1)}, EMA9 $${fmt(ctx.ema9)} / EMA20 $${fmt(ctx.ema20)} / EMA50 $${fmt(ctx.ema50)}${ctx.ema200 ? ` / EMA200 $${fmt(ctx.ema200)}` : ''}) · Structure: \`${ctx.structure.bias}\` (${ctx.structure.event})`);
      lines.push(`- **Technical Analysis:** Session VWAP **$${fmt(ctx.vwap)}** · RSI(14) **${ctx.rsi.toFixed(1)}** · MACD Hist **${(ctx.macd?.histogram ?? 0).toFixed(4)}** · ATR **$${fmt(ctx.atr)}** · RVOL **${ctx.rvol.toFixed(2)}x**${ctx.volumeProfile ? ` · POC $${fmt(ctx.volumeProfile.poc)} (VAL $${fmt(ctx.volumeProfile.val)} – VAH $${fmt(ctx.volumeProfile.vah)})` : ''}`);
      lines.push(`- **Liquidity:** SSL **$${fmt(ctx.sweeps.sellSideLiquidity)}** · BSL **$${fmt(ctx.sweeps.buySideLiquidity)}**${ctx.sweeps.previousDayLow ? ` · PDL $${fmt(ctx.sweeps.previousDayLow)} / PDH $${fmt(ctx.sweeps.previousDayHigh)}` : ''} · Sweep Status: ${ctx.sweeps.bullishReactionConfirmed ? 'Confirmed Bullish Sweep' : ctx.sweeps.bearishReactionConfirmed ? 'Confirmed Bearish Sweep' : 'No confirmed sweep reaction'}`);
      lines.push(`- **Important Price Levels:** Support [${ctx.sr.supportLevels.map(fmt).join(', ') || 'N/A'}] · Resistance [${ctx.sr.resistanceLevels.map(fmt).join(', ') || 'N/A'}]${diag ? ` · Suggested SL $${fmt(diag.suggestedStopLoss)} / TP $${fmt(diag.suggestedTakeProfit)}` : ''}`);
      lines.push(`- **Bullish Scenario:** ${bullScen}`);
      lines.push(`- **Bearish Scenario:** ${bearScen}`);
      lines.push(`- **Risk Factors:** ${c.vetoReasons.length > 0 ? c.vetoReasons.join('; ') : `ATR volatility ${c.regime.atrPercent}% (${c.regime.atrPercentile}th pct); respect 0.5% risk cap.`}`);
      lines.push(`- **Final Assessment:** **${c.action === 'HOLD' ? 'WAIT' : c.action}** (${c.consensusScore}/100, ${c.verdict}) — ${c.summary}`);
    }

    if (r.macroNews && r.macroNews.headlines.length > 0 && (intent.askedNews || intent.askedFullAnalysis)) {
      lines.push('');
      lines.push(`### Macro & Financial News (${r.macroNews.overallRegime})`);
      for (const h of r.macroNews.headlines.slice(0, 3)) {
        lines.push(`- **${h.title}** — *${h.source}* (\`${new Date(h.publishedAt).toISOString()}\`)`);
      }
    }

    return lines.join('\n');
  }

  private buildFollowUps(intent: ParsedUserIntent, r: ChatResearchContext): string[] {
    const sym = r.primary.symbol;
    return [
      `What are all six agents doing on ${sym}?`,
      `What about liquidity and key levels on ${sym}?`,
      `Show ${sym} on 1h timeframe`,
      `Why did the bot reject recent trades?`
    ];
  }

  private async tryHybridLlm(
    userMessage: string,
    intent: ParsedUserIntent,
    r: ChatResearchContext,
    history: ChatTurn[]
  ): Promise<{ text: string; providerLabel: string } | undefined> {
    const resolved = this.aiConfigStore.getResolved();
    if (!resolved.apiKey && resolved.provider !== 'ollama') return undefined;

    const p = r.primary;
    const c = p.council;
    const ctx = p.context;
    const perf = r.performance;

    const briefing = [
      `ASSET: ${p.symbol} (${p.timeframe}, ${p.exchangeHint}) | DataAvailable: ${p.dataAvailable} | Price: ${fmt(p.price)} | LastBar: ${p.lastTimestamp ? new Date(p.lastTimestamp).toISOString() : 'N/A'}`,
      c ? `COUNCIL: Action=${c.action} Score=${c.consensusScore}/100 Verdict=${c.verdict} Regime=${c.regime.detailedRegime} Strategy=${c.strategyProfile} Summary=${c.summary}` : 'COUNCIL: Unavailable',
      c ? `6_AGENTS: ${c.votes.map(v => `${v.agent}=${v.veto ? 'VETO' : v.vote}(${v.confidence}%):${v.reason}`).join(' | ')}` : '',
      ctx ? `TECH: VWAP=${fmt(ctx.vwap)} EMA9=${fmt(ctx.ema9)} EMA20=${fmt(ctx.ema20)} EMA50=${fmt(ctx.ema50)} EMA200=${fmt(ctx.ema200)} RSI=${ctx.rsi.toFixed(1)} ADX=${ctx.adx.toFixed(1)} RVOL=${ctx.rvol.toFixed(2)}x SSL=${fmt(ctx.sweeps.sellSideLiquidity)} BSL=${fmt(ctx.sweeps.buySideLiquidity)}` : '',
      `BOT_PERF: Equity=$${r.workerState.equity.toFixed(2)} OpenPos=${r.workerState.positions.length} Trades=${perf.totalTrades} WR=${perf.winRate}% PF=${perf.profitFactor} Exp=$${perf.expectancy}`,
      intent.askedFno ? 'NOTE: Live Options Chain / OI / PCR / IV feeds are NOT connected.' : ''
    ].filter(Boolean).join('\n');

    const systemPrompt = [
      'You are AetherQuant, a senior financial market researcher and quantitative trading assistant.',
      'Strictly base all prices, indicators, agent votes, and system metrics ONLY on the VERIFIED BRIEFING below. Never invent prices, news, or unavailable options data.',
      'If DataAvailable is false, state clearly that data is unavailable. WAIT is a valid conclusion.'
    ].join(' ');

    const userPayload = `VERIFIED BRIEFING:\n${briefing}\n\nUSER QUESTION: ${userMessage}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), resolved.provider === 'ollama' ? 35000 : 15000);

    try {
      if (resolved.provider === 'gemini' && resolved.apiKey) {
        const res = await fetch(`${resolved.baseUrl}/v1beta/models/${encodeURIComponent(resolved.model)}:generateContent?key=${encodeURIComponent(resolved.apiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: `${systemPrompt}\n\n${userPayload}` }] }] }),
          signal: controller.signal
        });
        if (res.ok) {
          const data = (await res.json()) as any;
          const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (text) return { text, providerLabel: `Gemini · ${resolved.model}` };
        }
      } else if ((resolved.provider === 'openai' || resolved.provider === 'openai_compatible') && resolved.apiKey) {
        const res = await fetch(`${resolved.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${resolved.apiKey}` },
          body: JSON.stringify({
            model: resolved.model,
            messages: [
              { role: 'system', content: systemPrompt },
              ...history.slice(-4).map(h => ({ role: h.role, content: h.content })),
              { role: 'user', content: userPayload }
            ],
            max_tokens: 900,
            temperature: 0.25
          }),
          signal: controller.signal
        });
        if (res.ok) {
          const data = (await res.json()) as any;
          const text = data?.choices?.[0]?.message?.content?.trim();
          if (text) return { text, providerLabel: resolved.model };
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
