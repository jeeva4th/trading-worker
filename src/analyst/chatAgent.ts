import { ExchangeConnector } from '../connectors/exchange';
import { PaperTrader } from '../engine/paperTrader';
import { EconomicNewsEngine } from '../news';
import { AgentSkillRegistry } from '../agents/skillRegistry';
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
    const rawReply = llmOut?.text || this.buildDeterministicResponse(intent, research);
    const reply = this.validateResponse(rawReply, intent, research);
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
      return `Hello! I am the **AetherQuant Financial Market Intelligence Assistant**. My job is to help you analyze markets, explain what your trading agents and risk guards are doing, review trade performance, and track macro news. Ask me in your own words about any asset, setup, or your bot's status.`;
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

    if (intent.askedSupportedAssets) {
      const wl = (r.workerState.watchlist || []).join(', ');
      lines.push('SUPPORTED ASSETS & MARKETS');
      lines.push(`- **Active Bot Watchlist:** ${wl || 'XAU/USD, BTC/USDT, ETH/USDT, SOL/USDT, BNB/USDT, XRP/USDT, NIFTY50, BANKNIFTY'}`);
      lines.push('- **Commodities:** `XAU/USD` (Gold), `XAG/USD` (Silver), `USOIL`, `NGAS`');
      lines.push('- **Crypto (Binance):** `BTC/USDT`, `ETH/USDT`, `SOL/USDT`, `BNB/USDT`, `XRP/USDT`, `DOGE/USDT` (or any `COIN/USDT` pair)');
      lines.push('- **Indian Indices & Stocks (NSE/BSE):** `NIFTY50`, `BANKNIFTY`, `SENSEX`, `FINNIFTY`, `MIDCPNIFTY`, `INDIAVIX`, `RELIANCE.NS`, `TCS.NS`, `HDFCBANK.NS`, `INFY.NS`');
      lines.push('- **Global Indices & US Stocks:** `SPX`, `NDX`, `DJI`, `AAPL`, `NVDA`, `TSLA`, `MSFT`');
      lines.push('- **Forex:** `EUR/USD`, `GBP/USD`, `USD/JPY`, `USD/INR`');
      lines.push('');
      lines.push('You can ask me to analyze any of these (or paste a TradingView link/symbol), check MTF alignment, or run `scan markets` for top setups.');
      lines.push('');
    }

    // 1. Direct Position, Order, Risk Exposure, Daily Session & Data Health Handlers (Answer FIRST!)
    if (intent.askedOpenPositions) {
      lines.push('OPEN POSITIONS');
      if (r.openPositions.length === 0) {
        lines.push('You currently have no open positions.');
      } else {
        for (const pos of r.openPositions) {
          lines.push(`- **Instrument:** ${pos.symbol} (${pos.timeframe})`);
          lines.push(`  - Direction: ${pos.direction}`);
          lines.push(`  - Entry: $${fmt(pos.entryPrice)} | Current price: $${fmt(pos.currentPrice)}`);
          lines.push(`  - Quantity: ${pos.quantity.toFixed(6)}`);
          lines.push(`  - Stop loss: ${pos.stopLoss !== null ? `$${fmt(pos.stopLoss)}` : 'None'} | Take profit: ${pos.takeProfit !== null ? `$${fmt(pos.takeProfit)}` : 'None'}`);
          lines.push(`  - Unrealized P&L: $${pos.unrealizedPnl.toFixed(2)} | Status: ${pos.status}`);
        }
      }
      lines.push('');
      lines.push('PORTFOLIO SUMMARY');
      lines.push(`- Available capital: $${r.riskExposure.availableCapital.toFixed(2)}`);
      lines.push(`- Total exposure: $${r.riskExposure.totalNotionalExposure.toFixed(2)} (${r.riskExposure.exposurePercent}% of equity)`);
      lines.push(`- Realized P&L: $${r.riskExposure.realizedPnl.toFixed(2)}`);
      lines.push(`- Unrealized P&L: $${r.riskExposure.unrealizedPnl.toFixed(2)}`);
      lines.push('');
    }

    if (intent.askedPendingOrders) {
      lines.push('PENDING ORDERS');
      if (r.pendingOrders.length === 0) {
        lines.push('You currently have no pending orders.');
      } else {
        for (const o of r.pendingOrders) {
          lines.push(`- \`${o.symbol}\` ${o.side} Qty ${o.requestedQty} @ $${fmt(o.requestedPrice)} — Status: ${o.status}`);
        }
      }
      lines.push('');
    }

    if (intent.askedRiskExposure && !intent.askedOpenPositions) {
      const rx = r.riskExposure;
      lines.push('PORTFOLIO EXPOSURE & RISK');
      lines.push(`- **Current Dollar Risk to Stop Loss:** $${rx.totalDollarRiskToSl.toFixed(2)} (${rx.riskPercentOfEquity}% of $${rx.equity.toFixed(2)} equity)`);
      lines.push(`- **Total Notional Exposure:** $${rx.totalNotionalExposure.toFixed(2)} (${rx.exposurePercent}% of equity across ${r.openPositions.length} open position(s))`);
      lines.push(`- **Available Capital:** $${rx.availableCapital.toFixed(2)} | **Realized P&L:** $${rx.realizedPnl.toFixed(2)} | **Unrealized P&L:** $${rx.unrealizedPnl.toFixed(2)}`);
      lines.push(`- **Daily Risk State:** Today P&L $${rx.dailyPnl.toFixed(2)} (${rx.dailyTradesCount} trades) · Consecutive Losses: ${rx.consecutiveLosses}${rx.killSwitchReason ? ` · **Kill Switch:** ${rx.killSwitchReason}` : ''}`);
      lines.push('');
    }

    if (intent.askedDailyReport) {
      const ds = r.dailySummary;
      lines.push(`DAILY TRADING SESSION REPORT (${ds.dayKey} UTC)`);
      lines.push(`- **Trades Executed Today:** ${ds.tradesCount} (${ds.wins} Wins / ${ds.losses} Losses)`);
      lines.push(`- **Today's Realized P&L:** $${ds.realizedPnl.toFixed(2)} | **Open Positions:** ${r.openPositions.length} (Unrealized $${r.riskExposure.unrealizedPnl.toFixed(2)})`);
      lines.push(`- **Rejected Setups Today:** ${ds.rejectionsCount}`);
      if (ds.trades.length > 0) {
        lines.push('- **Today\'s Trades:**');
        for (const t of ds.trades.slice(0, 8)) {
          lines.push(`  - \`${t.symbol || r.primary.symbol} ${t.type}\` Entry $${fmt(t.entryPrice)} -> Exit $${fmt(t.exitPrice)} | PnL: $${t.pnl.toFixed(2)} — *${t.exitReason}*`);
        }
      } else {
        lines.push('- No closed trades recorded yet today.');
      }
      if (ds.recentRejections.length > 0) {
        lines.push('- **Top Rejection Reasons Today:**');
        for (const rj of ds.recentRejections.slice(0, 3)) {
          lines.push(`  - \`${rj.symbol} ${rj.timeframe}\` (${rj.side}, score ${rj.score}): ${rj.reason}`);
        }
      }
      lines.push('');
    }

    if (intent.askedDataHealth) {
      const tsStr = p.lastTimestamp ? new Date(p.lastTimestamp).toISOString() : 'N/A';
      const ageMin = p.lastTimestamp ? Math.round((Date.now() - p.lastTimestamp) / 60000) : null;
      lines.push(`MARKET DATA FEED HEALTH — ${p.symbol} (${p.timeframe})`);
      lines.push(`- **Feed Status:** ${!p.dataAvailable ? 'UNAVAILABLE' : p.isStale ? 'STALE / HISTORICAL' : 'LIVE'}`);
      lines.push(`- **Exchange / Source:** ${p.exchangeHint} | **Session:** ${p.sessionStatus.session} (${p.sessionStatus.reason})`);
      lines.push(`- **Latest Candle:** ${tsStr}${ageMin !== null ? ` (${ageMin} min ago)` : ''}`);
      if (p.dataError) lines.push(`- **Error:** ${p.dataError}`);
      lines.push('');
    }

    if (intent.askedMtf && p.mtfMatrix.length > 0) {
      const tf15 = p.mtfMatrix.find(m => m.timeframe === '15m');
      const tf1h = p.mtfMatrix.find(m => m.timeframe === '1h');
      const aligned15_1h = tf15 && tf1h ? tf15.bias === tf1h.bias && tf15.bias !== 'NEUTRAL' : false;
      lines.push(`MULTI-TIMEFRAME ALIGNMENT — ${p.symbol}`);
      if (tf15 && tf1h) {
        lines.push(`- **15m vs 1h Alignment:** ${aligned15_1h ? `ALIGNED (${tf15.bias})` : `CONFLICTING / NOT ALIGNED (15m is ${tf15.bias}, 1h is ${tf1h.bias})`}`);
      }
      for (const m of p.mtfMatrix) {
        lines.push(`- **${m.timeframe}:** ${m.bias} (RSI ${m.rsi}, ADX ${m.adx})`);
      }
      lines.push('');
    }

    // 2. F&O / Missing Data Disclosure (Mandatory Accuracy Rule)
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

    // 3. All 6 Agents Status & Best Agent Ranking
    if (intent.askedAgentsStatus) {
      const lc = r.learningState;
      if (intent.askedBestAgent && lc.agentProfiles.length > 0) {
        const byBest = [...lc.agentProfiles].sort((a, b) => b.intelligenceScore - a.intelligenceScore || b.netPnlContribution - a.netPnlContribution);
        const best = byBest[0];
        lines.push(`BEST PERFORMING AGENT (${lc.totalTradesObserved} observed trades)`);
        lines.push(`- **Top Agent:** **${best.agent}** — Intelligence Score **${best.intelligenceScore}/100**, Directional Accuracy **${best.directionalAccuracy}%**, Net PnL Contribution **$${best.netPnlContribution.toFixed(2)}**`);
        lines.push('');
        lines.push('| Agent | IQ Score | Accuracy | Net PnL Contribution |');
        lines.push('| --- | --- | --- | --- |');
        for (const ap of byBest) {
          lines.push(`| **${ap.agent}** | ${ap.intelligenceScore}/100 | ${ap.directionalAccuracy}% | $${ap.netPnlContribution.toFixed(2)} |`);
        }
        lines.push('');
      }
      if (c) {
        lines.push(`### 6-Agent Council Status — ${p.symbol} (${p.timeframe})`);
        lines.push(`**Final Decision:** \`${c.action === 'HOLD' ? 'WAIT' : c.action}\` · **Consensus:** ${c.consensusScore}/100 (${c.verdict}) · **Regime:** \`${c.regime.detailedRegime}\` -> \`${c.strategyProfile}\``);
        if (p.debate) {
          lines.push(`**Bull vs Bear Debate:** \`${p.debate.verdict}\` (net conviction ${p.debate.netConviction}) — ${p.debate.synthesis}`);
        }
        lines.push('');
        lines.push('| Agent | Vote | Confidence | Reasoning |');
        lines.push('| --- | --- | --- | --- |');
        for (const v of c.votes) {
          lines.push(`| **${v.agent}** | ${v.veto ? 'VETO' : v.vote === 'HOLD' ? 'WAIT' : v.vote} | ${v.confidence}% | ${v.reason} |`);
        }
        lines.push('');
      }
    }

    // 4. Why Bot Entered / Rejected / Waiting / Sold
    if (intent.askedWhyDecision) {
      lines.push(`QUESTION: ${intent.rawMessage}`);
      lines.push(`FINDINGS & ACTUAL EVIDENCE (${p.symbol} ${p.timeframe}):`);
      lines.push(`- **Market Session:** ${p.sessionStatus.session} (Open: ${p.sessionStatus.isOpen ? 'YES' : 'NO'} — ${p.sessionStatus.reason})`);
      lines.push(`- **Data Freshness:** ${p.dataAvailable ? (p.isStale ? `STALE (${new Date(p.lastTimestamp!).toISOString()})` : `LIVE (${new Date(p.lastTimestamp!).toISOString()})`) : `UNAVAILABLE (${p.dataError})`}`);
      if (r.riskExposure.dailyLossLimitHit || r.riskExposure.emergencyShutdown || r.riskExposure.cooldownUntil) {
        lines.push(`- **Risk Gate Block:** ${r.riskExposure.killSwitchReason || 'Cooldown / Daily loss limit active'}`);
      }
      if (c) {
        lines.push(`- **Current Council Verdict:** \`${c.action === 'HOLD' ? 'WAIT' : c.action}\` (${c.consensusScore}/100, ${c.verdict}) — ${c.summary}`);
        if (c.vetoReasons.length > 0) {
          lines.push(`- **Active Vetoes / Missing Conditions:** ${c.vetoReasons.join(' | ')}`);
        }
      }
      const recentRej = (r.workerState.rejectedSetups || []).filter(rj => !intent.rawMessage.toLowerCase().includes('nifty') || rj.symbol.includes('NIFTY')).slice(0, 4);
      if (recentRej.length > 0) {
        lines.push('- **Recent Rejected Setups:**');
        for (const rej of recentRej) {
          lines.push(`  - \`${rej.symbol} ${rej.timeframe}\` (${rej.side} @ $${fmt(rej.price)}, Score ${rej.score}): ${rej.reasons[0]}`);
        }
      }
      const sellAsked = /\bsell\b/i.test(lowerMsg);
      const matchingTrades = (r.workerState.trades || [])
        .filter(t => !sellAsked || t.type === 'SHORT')
        .slice(0, 3);
      if (matchingTrades.length > 0) {
        lines.push(`- **Most Recent ${sellAsked ? 'SELL/SHORT ' : ''}Executed Trades:**`);
        for (const t of matchingTrades) {
          const slDistPct = t.stopLoss && t.entryPrice ? ((Math.abs(t.entryPrice - t.stopLoss) / t.entryPrice) * 100).toFixed(2) : 'N/A';
          lines.push(`  - \`${t.symbol || p.symbol} ${t.type}\` (${t.strategyId || r.workerState.strategyId}, ${t.timeframe || p.timeframe}) Entry $${fmt(t.entryPrice)} -> Exit $${fmt(t.exitPrice)} | SL Dist ${slDistPct}% | **PnL:** $${t.pnl.toFixed(2)} — *${t.exitReason}*`);
        }
      }
      lines.push('');
    }

    // 5. Why Losing Money / Recent Losses / Expectancy / Learning History / Portfolio
    const showGenericPortfolio = intent.askedPortfolio && !intent.askedOpenPositions && !intent.askedPendingOrders && !intent.askedRiskExposure;
    if (intent.askedWhyLosing || intent.askedRecentLosses || intent.askedStrategyExpectancy || intent.askedLearningHistory || showGenericPortfolio) {
      const perf = r.performance;
      const lc = r.learningState;
      if (intent.askedRecentLosses) {
        const recentLosses = (r.workerState.trades || []).filter(t => t.pnl < 0).slice(0, 3);
        lines.push(`RECENT LOSING TRADES INVESTIGATION`);
        if (recentLosses.length === 0) {
          lines.push('- No losing trades found in the recorded trade ledger.');
        } else {
          for (const t of recentLosses) {
            const slPct = t.stopLoss && t.entryPrice ? ((Math.abs(t.entryPrice - t.stopLoss) / t.entryPrice) * 100).toFixed(2) : 'N/A';
            lines.push(`- \`${t.symbol || r.primary.symbol} ${t.type}\` (${t.timeframe || r.workerState.timeframe}) Entry $${fmt(t.entryPrice)} -> Exit $${fmt(t.exitPrice)} | SL Dist: ${slPct}% | **PnL:** $${t.pnl.toFixed(2)} — *${t.exitReason}*`);
          }
          const avgSl = recentLosses.filter(t => t.stopLoss && t.entryPrice).map(t => (Math.abs(t.entryPrice - t.stopLoss!) / t.entryPrice) * 100);
          if (avgSl.length > 0) {
            const meanSl = avgSl.reduce((a, b) => a + b, 0) / avgSl.length;
            lines.push(`- **Root Cause Pattern:** Average stop distance on these losses was **${meanSl.toFixed(2)}%** (${meanSl < 0.75 ? 'very tight stop noise sweep' : 'structural stop hit'}) on \`${recentLosses[0].timeframe || r.workerState.timeframe}\`.`);
          }
        }
        lines.push('');
      }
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

    const focusedSystemQuery =
      intent.askedOpenPositions ||
      intent.askedPendingOrders ||
      intent.askedRiskExposure ||
      intent.askedDailyReport ||
      intent.askedDataHealth ||
      intent.askedMtf ||
      intent.askedBestAsset ||
      intent.askedAgentsStatus ||
      intent.askedWhyDecision ||
      intent.askedWhyLosing ||
      intent.askedLearningHistory ||
      intent.askedPortfolio ||
      intent.askedStrategyExpectancy ||
      intent.askedSupportedAssets;

    // 6. Focused Liquidity / Levels / Patterns / News or Full 9-Section Market Analysis
    if (!p.dataAvailable && (!focusedSystemQuery || intent.askedFullAnalysis || intent.askedDataHealth || intent.askedMtf || intent.askedLiquidity || intent.askedLevels || intent.askedPatterns || intent.askedPriceAction)) {
      lines.push(`### Data Availability Notice — ${p.symbol} (${p.timeframe})`);
      lines.push(`Live/historical candle data for **${p.symbol}** (${p.exchangeHint}) is currently **unavailable** (feed/network error — try again shortly). I cannot fabricate prices or chart levels without verified market data.`);
      return lines.join('\n');
    }

    if ((intent.askedFullAnalysis || !focusedSystemQuery) && ctx && c) {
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
      `ASSET: ${p.symbol} (${p.timeframe}, ${p.exchangeHint}) | DataAvailable: ${p.dataAvailable} | Stale: ${p.isStale} | Session: ${p.sessionStatus.session} (Open=${p.sessionStatus.isOpen}) | Price: ${fmt(p.price)} | LastBar: ${p.lastTimestamp ? new Date(p.lastTimestamp).toISOString() : 'N/A'}`,
      `OPEN_POSITIONS (${r.openPositions.length}): ${r.openPositions.length === 0 ? 'NONE' : r.openPositions.map(op => `${op.symbol} ${op.direction} qty=${op.quantity} entry=${fmt(op.entryPrice)} cur=${fmt(op.currentPrice)} sl=${op.stopLoss ?? 'none'} tp=${op.takeProfit ?? 'none'} uPnL=$${op.unrealizedPnl}`).join(' | ')}`,
      `PENDING_ORDERS (${r.pendingOrders.length}): ${r.pendingOrders.length === 0 ? 'NONE' : r.pendingOrders.map(o => `${o.symbol} ${o.side} qty=${o.requestedQty} @ ${fmt(o.requestedPrice)}`).join(' | ')}`,
      `RISK_EXPOSURE: Equity=$${r.riskExposure.equity.toFixed(2)} Cash=$${r.riskExposure.availableCapital.toFixed(2)} Notional=$${r.riskExposure.totalNotionalExposure} (${r.riskExposure.exposurePercent}%) RiskToSL=$${r.riskExposure.totalDollarRiskToSl} (${r.riskExposure.riskPercentOfEquity}%) DailyPnL=$${r.riskExposure.dailyPnl} KillSwitch=${r.riskExposure.killSwitchReason || 'NONE'}`,
      `TODAY_SESSION (${r.dailySummary.dayKey}): Trades=${r.dailySummary.tradesCount} (${r.dailySummary.wins}W/${r.dailySummary.losses}L) RealizedPnL=$${r.dailySummary.realizedPnl} Rejections=${r.dailySummary.rejectionsCount}`,
      p.mtfMatrix.length > 0 ? `MTF_MATRIX: ${p.mtfMatrix.map(m => `${m.timeframe}=${m.bias}(RSI=${m.rsi},ADX=${m.adx})`).join(' | ')}` : '',
      c ? `COUNCIL: Action=${c.action} Score=${c.consensusScore}/100 Verdict=${c.verdict} Regime=${c.regime.detailedRegime} Strategy=${c.strategyProfile} Summary=${c.summary}` : 'COUNCIL: Unavailable',
      p.debate ? `BULL_BEAR_DEBATE: ${p.debate.verdict} (net=${p.debate.netConviction}, riskGate=${p.debate.riskGatePassed}) — ${p.debate.synthesis}` : '',
      c ? `6_AGENTS: ${c.votes.map(v => `${v.agent}=${v.veto ? 'VETO' : v.vote}(${v.confidence}%):${v.reason}`).join(' | ')}` : '',
      ctx ? `TECH: VWAP=${fmt(ctx.vwap)} EMA9=${fmt(ctx.ema9)} EMA20=${fmt(ctx.ema20)} EMA50=${fmt(ctx.ema50)} EMA200=${fmt(ctx.ema200)} RSI=${ctx.rsi.toFixed(1)} ADX=${ctx.adx.toFixed(1)} RVOL=${ctx.rvol.toFixed(2)}x SSL=${fmt(ctx.sweeps.sellSideLiquidity)} BSL=${fmt(ctx.sweeps.buySideLiquidity)}` : '',
      `BOT_PERF: Trades=${perf.totalTrades} WR=${perf.winRate}% PF=${perf.profitFactor} Exp=$${perf.expectancy}`,
      r.primary.patterns?.appliedSkills?.length ? `APPLIED_SKILLS: ${r.primary.patterns.appliedSkills.join(', ')}` : '',
      intent.askedFno ? 'NOTE: Live Options Chain / OI / PCR / IV feeds are NOT connected.' : ''
    ].filter(Boolean).join('\n');

    const isOpenConversation = intent.isGreeting || (intent.askedConceptOnly && !intent.askedFullAnalysis && !intent.askedPortfolio);
    const activeSkillContext = isOpenConversation ? '' : AgentSkillRegistry.buildSkillPromptContext(userMessage, 1600);
    const systemPrompt = isOpenConversation
      ? [
          'You are AetherQuant, a personal quantitative trading and market research assistant.',
          'Answer conversationally, naturally, and directly in your own words.',
          'Your job is to help the user analyze Indian and global markets (NIFTY 50, equities, gold, crude, crypto), review setups and risk management, explain trading concepts, and monitor their automated trading bot.',
          'Do NOT dump ticker prices, indicators, NIFTY quotes, or open positions unless the user specifically asks about a market or their portfolio.',
          'Keep your reply concise and helpful.'
        ].join(' ')
      : [
          'You are AetherQuant, a senior financial market researcher and quantitative trading assistant.',
          'Strictly base all prices, indicators, agent votes, and system metrics ONLY on the VERIFIED BRIEFING below. Never invent prices, news, or unavailable options data.',
          'If DataAvailable is false, state clearly that data is unavailable. WAIT is a valid conclusion.',
          activeSkillContext ? `\n\nINSTALLED ANALYTICAL SKILLS (follow these frameworks when relevant):\n${activeSkillContext}` : ''
        ].join(' ');

    const userPayload = isOpenConversation
      ? userMessage
      : `VERIFIED BRIEFING:\n${briefing}\n\nUSER QUESTION: ${userMessage}`;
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
      } else if (resolved.provider === 'ollama') {
        const res = await fetch(`${resolved.baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: resolved.model,
            stream: false,
            messages: [
              { role: 'system', content: systemPrompt },
              ...history.slice(-4).map(h => ({ role: h.role, content: h.content })),
              { role: 'user', content: userPayload }
            ],
            options: {
              temperature: 0.25,
              num_predict: 900
            }
          }),
          signal: controller.signal
        });
        if (res.ok) {
          const data = (await res.json()) as any;
          const text = data?.message?.content?.trim();
          if (text) return { text, providerLabel: `Ollama · ${resolved.model}` };
        }
      }
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
    return undefined;
  }

  /**
   * Self-evaluation & quality control gate before returning a response:
   * verifies open-position honesty and stale-data disclosure.
   */
  private validateResponse(reply: string, intent: ParsedUserIntent, r: ChatResearchContext): string {
    let out = reply.trim();
    if (intent.askedOpenPositions && r.openPositions.length === 0 && !/no open positions/i.test(out)) {
      out = `You currently have no open positions.\n\n${out}`;
    }
    const isMarketQuery =
      intent.askedFullAnalysis ||
      intent.askedMtf ||
      intent.askedLiquidity ||
      intent.askedLevels ||
      intent.askedPatterns ||
      intent.askedPriceAction ||
      intent.askedDataHealth ||
      intent.askedWhyDecision;
    if (isMarketQuery && r.primary.dataAvailable && r.primary.isStale && !/stale|historical/i.test(out)) {
      const ts = r.primary.lastTimestamp ? new Date(r.primary.lastTimestamp).toISOString() : 'unknown';
      out = `> **Data Freshness Notice:** Market data for ${r.primary.symbol} is **STALE/HISTORICAL** (last bar: \`${ts}\`).\n\n${out}`;
    }
    return out;
  }
}
