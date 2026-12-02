import { CouncilDecision } from '../agents/tradingCouncil';
import { PerformanceReport } from '../analytics/performanceEngine';
import { detectMarketSession } from '../intelligence/marketRegime';
import { LearningCenterPayload } from '../learning/learningCoordinator';
import { Position, TradeRecord } from '../types';

export function escTg(text: unknown): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function fmtTgPrice(price: number | undefined | null): string {
  if (price === undefined || price === null || !Number.isFinite(price)) return 'N/A';
  if (Math.abs(price) < 5) return `$${price.toFixed(4)}`;
  return `$${price.toFixed(2)}`;
}

export function fmtTgUsd(amount: number | undefined | null, signed = false): string {
  if (amount === undefined || amount === null || !Number.isFinite(amount)) return 'N/A';
  const sign = signed ? (amount >= 0 ? '+' : '-') : (amount < 0 ? '-' : '');
  return `${sign}$${Math.abs(amount).toFixed(2)}`;
}

export function fmtTgTime(ts: number | undefined | null, timeZone = 'Asia/Kolkata'): string {
  if (!ts || !Number.isFinite(ts)) return 'N/A';
  return new Date(ts).toLocaleString('en-IN', {
    timeZone,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }) + (timeZone === 'Asia/Kolkata' ? ' IST' : ' UTC');
}

export function fmtDuration(startMs: number, endMs: number): string {
  const diffSec = Math.max(0, Math.floor((endMs - startMs) / 1000));
  const d = Math.floor(diffSec / 86400);
  const h = Math.floor((diffSec % 86400) / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  const parts: string[] = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (parts.length === 0 || s > 0) parts.push(`${s}s`);
  return parts.join(' ');
}

export function directionBadge(side: 'LONG' | 'SHORT'): string {
  return side === 'LONG' ? '🟢🟩📈 BUY ENTRY / LONG' : '🔴🟥📉 SELL ENTRY / SHORT';
}

export interface TradeOpenedTemplateInput {
  position: Position;
  exchange: string;
  timeframe: string;
  strategyName: string;
  expectedRiskUsd: number;
  tp1Price?: number;
  equity: number;
  availableBalance: number;
  marginUsed: number;
  reason?: string;
  council?: CouncilDecision | null;
}

export function formatTradeOpenedHtml(p: TradeOpenedTemplateInput): string {
  const pos = p.position;
  const side = pos.side || 'LONG';
  const header = side === 'LONG'
    ? '🟢🟩📈 <b>BUY ENTRY — LONG POSITION OPENED</b>'
    : '🔴🟥📉 <b>SELL ENTRY — SHORT POSITION OPENED</b>';
  const notional = pos.amount * pos.entryPrice;
  const sl = pos.stopLoss;
  const tp2 = pos.takeProfit;
  const riskDist = sl !== undefined ? Math.abs(pos.entryPrice - sl) : 0;
  const rewardDist = tp2 !== undefined ? Math.abs(tp2 - pos.entryPrice) : 0;
  const rr = riskDist > 0 ? rewardDist / riskDist : 0;
  const expectedRewardUsd = riskDist > 0 ? (p.expectedRiskUsd * rr) : 0;
  const session = detectMarketSession(pos.symbol, pos.entryTime);

  const diag = p.council?.signal?.diagnostics;
  const trendStr = p.council?.regime?.detailedRegime || pos.regime || 'N/A';
  const structVote = p.council?.votes?.find(v => v.agent.includes('Structure'));
  const liqVote = p.council?.votes?.find(v => v.agent.includes('Liquidity'));
  const techVote = p.council?.votes?.find(v => v.agent.includes('Technical'));
  const consensusStr = p.council
    ? `${p.council.action === 'HOLD' ? 'WAIT' : p.council.action} (${p.council.supportingAgents?.length || 0}/${p.council.votes?.length || 15} supporting)`
    : 'Direct / Strategy Trigger';
  const confStr = p.council
    ? `${p.council.consensusScore}/100 (Heuristic)`
    : pos.setupScore !== undefined
      ? `${pos.setupScore}/100`
      : 'N/A';

  return [
    header,
    '',
    '━━━━━━━━━━━━━━━━━━',
    '',
    '📊 <b>TRADE DETAILS</b>',
    `• Asset: <b>${escTg(pos.symbol)}</b>`,
    `• Direction: ${directionBadge(side)}`,
    `• Exchange: ${escTg(p.exchange)}`,
    `• Entry Price: <code>${fmtTgPrice(pos.entryPrice)}</code>`,
    `• Quantity: <code>${pos.amount.toFixed(4)}</code>`,
    `• Position Value: <code>${fmtTgUsd(notional)}</code>`,
    `• Leverage: <code>1x (Spot/Paper)</code>`,
    `• Order Type: Market`,
    '',
    '⏰ <b>TIMING</b>',
    `• Entry Time: <code>${fmtTgTime(pos.entryTime)}</code>`,
    `• Trading Session: ${escTg(session)}`,
    `• Timeframe: ${escTg(p.timeframe)}`,
    `• Trade ID: <code>${escTg(pos.orderId || pos.id || 'N/A')}</code>`,
    '',
    '🎯 <b>TRADE PLAN</b>',
    `• Stop Loss: <code>${fmtTgPrice(sl)}</code>`,
    `• Take Profit 1: <code>${fmtTgPrice(p.tp1Price)}</code>`,
    `• Take Profit 2: <code>${fmtTgPrice(tp2)}</code>`,
    `• Expected Risk: <code>${fmtTgUsd(p.expectedRiskUsd)}</code>`,
    `• Expected Reward: <code>${fmtTgUsd(expectedRewardUsd)}</code>`,
    `• Planned R:R: <code>${rr > 0 ? `1:${rr.toFixed(2)}` : 'N/A'}</code>`,
    '',
    '🧠 <b>AI DECISION</b>',
    `• Strategy: ${escTg(p.strategyName)}`,
    `• Market Trend: ${escTg(trendStr)}`,
    `• Market Structure: ${escTg(structVote?.reason || diag?.structureState || 'N/A')}`,
    `• Liquidity: ${escTg(liqVote?.reason || diag?.sweepType || 'N/A')}`,
    `• Technical Confirmation: ${escTg(techVote?.reason || p.reason || 'N/A')}`,
    `• Agent Consensus: ${escTg(consensusStr)}`,
    `• Confidence: ${escTg(confStr)}`,
    '',
    '💼 <b>PORTFOLIO</b>',
    `• Account Equity: <code>${fmtTgUsd(p.equity)}</code>`,
    `• Available Balance: <code>${fmtTgUsd(p.availableBalance)}</code>`,
    `• Margin Used: <code>${fmtTgUsd(p.marginUsed)}</code>`,
    '',
    '━━━━━━━━━━━━━━━━━━',
    '🤖 <b>AI TRADING WORKER</b>'
  ].join('\n');
}

export interface TradeClosedTemplateInput {
  trade: TradeRecord;
  strategyName: string;
  equityAfter: number;
  council?: CouncilDecision | null;
  classification?: string;
}

export function formatTradeClosedHtml(p: TradeClosedTemplateInput): string {
  const t = p.trade;
  const won = t.pnl >= 0;
  const side = t.type;
  const isPartial = Boolean(t.partialExit);
  const sym = t.symbol || 'ASSET';
  const duration = fmtDuration(t.entryTime, t.exitTime);
  const session = detectMarketSession(sym, t.exitTime);
  const grossPnl = t.grossPnl ?? (t.pnl + (t.feesPaid || 0) + (t.slippageCost || 0) + (t.spreadCost || 0));
  const fees = t.feesPaid ?? 0;
  const slip = (t.slippageCost || 0) + (t.spreadCost || 0);
  const expectedRisk = (t.initialRisk || 0) * t.amount;

  if (won) {
    const title = isPartial
      ? `🏆🟢🟩📈 <b>PARTIAL PROFIT BOOKED (${side === 'LONG' ? 'BUY' : 'SELL'})</b>`
      : `🏆🏅🟢🟩📈 <b>WINNING TRADE CLOSED</b>`;
    return [
      title,
      '',
      '━━━━━━━━━━━━━━━━━━',
      '',
      '📊 <b>TRADE DETAILS</b>',
      `• Asset: <b>${escTg(sym)}</b>`,
      `• Position: ${directionBadge(side)}${isPartial ? ' (Partial Exit)' : ''}`,
      `• Entry Price: <code>${fmtTgPrice(t.entryPrice)}</code>`,
      `• Exit Price: <code>${fmtTgPrice(t.exitPrice)}</code>`,
      `• Quantity: <code>${t.amount.toFixed(4)}</code>`,
      `• Leverage: <code>1x (Spot/Paper)</code>`,
      '',
      '⏰ <b>TRADE TIMING</b>',
      `• Entry Time: <code>${fmtTgTime(t.entryTime)}</code>`,
      `• Exit Time: <code>${fmtTgTime(t.exitTime)}</code>`,
      `• Duration: <code>${duration}</code>`,
      `• Exit Session: ${escTg(session)}`,
      '',
      '💰 <b>FINANCIAL RESULTS</b>',
      `• Gross P&amp;L: <code>${fmtTgUsd(grossPnl, true)}</code>`,
      `• Trading Fees: <code>${fmtTgUsd(fees)}</code>`,
      `• Funding Fees: <code>$0.00</code>`,
      `• Net P&amp;L: 🟢🟩📈 <b>${fmtTgUsd(t.pnl, true)}</b> 🏆`,
      `• Return: <code>${t.pnlPercent >= 0 ? '+' : ''}${t.pnlPercent.toFixed(2)}%</code>`,
      `• R-Multiple: <code>${t.rMultiple !== undefined ? `${t.rMultiple >= 0 ? '+' : ''}${t.rMultiple}R` : 'N/A'}</code>`,
      `• Equity After Trade: <code>${fmtTgUsd(p.equityAfter)}</code>`,
      '',
      '🎯 <b>TRADE EXECUTION</b>',
      `• Exit Reason: ${escTg(t.exitReason)}`,
      `• Original Stop Loss: <code>${fmtTgPrice(t.stopLoss)}</code>`,
      `• Original Take Profit: <code>${fmtTgPrice(t.takeProfit)}</code>`,
      `• Maximum Favorable Excursion: <code>${t.mfePercent !== undefined ? `+${t.mfePercent.toFixed(2)}%` : 'N/A'}</code>`,
      `• Maximum Adverse Excursion: <code>${t.maePercent !== undefined ? `${t.maePercent.toFixed(2)}%` : 'N/A'}</code>`,
      '',
      '🧠 <b>AI PERFORMANCE</b>',
      `• Winning Strategy: ${escTg(p.strategyName)}`,
      `• Agent Decisions: ${escTg(p.council ? `${p.council.supportingAgents?.length || 0} supporting` : `Score ${t.setupScore ?? 'N/A'}`)}`,
      `• Entry Quality: ${escTg(t.setupScore !== undefined ? `${t.setupScore}/100` : 'N/A')}`,
      `• Exit Quality: ${escTg(t.rMultiple !== undefined && t.rMultiple >= 1.5 ? 'Strong Capture' : 'Locked Profit')}`,
      '',
      '━━━━━━━━━━━━━━━━━━',
      '🏆🏅 <b>PROFITABLE TRADE</b>'
    ].join('\n');
  }

  const title = isPartial
    ? `🩸💔🔴🟥📉 <b>PARTIAL LOSS REALIZED (${side === 'LONG' ? 'BUY' : 'SELL'})</b>`
    : `🩸💔🔴🟥📉 <b>LOSING TRADE CLOSED</b>`;
  return [
    title,
    '',
    '━━━━━━━━━━━━━━━━━━',
    '',
    '📊 <b>TRADE DETAILS</b>',
    `• Asset: <b>${escTg(sym)}</b>`,
    `• Position: ${directionBadge(side)}${isPartial ? ' (Partial Exit)' : ''}`,
    `• Entry Price: <code>${fmtTgPrice(t.entryPrice)}</code>`,
    `• Exit Price: <code>${fmtTgPrice(t.exitPrice)}</code>`,
    `• Quantity: <code>${t.amount.toFixed(4)}</code>`,
    `• Leverage: <code>1x (Spot/Paper)</code>`,
    '',
    '⏰ <b>TRADE TIMING</b>',
    `• Entry Time: <code>${fmtTgTime(t.entryTime)}</code>`,
    `• Exit Time: <code>${fmtTgTime(t.exitTime)}</code>`,
    `• Duration: <code>${duration}</code>`,
    `• Trading Session: ${escTg(session)}`,
    '',
    '💸 <b>FINANCIAL RESULTS</b>',
    `• Gross P&amp;L: <code>${fmtTgUsd(grossPnl, true)}</code>`,
    `• Trading Fees: <code>${fmtTgUsd(fees)}</code>`,
    `• Funding Fees: <code>$0.00</code>`,
    `• Net P&amp;L: 🔴🟥📉 <b>${fmtTgUsd(t.pnl, true)}</b> 🩸`,
    `• Return: <code>${t.pnlPercent.toFixed(2)}%</code>`,
    `• R-Multiple: <code>${t.rMultiple !== undefined ? `${t.rMultiple}R` : 'N/A'}</code>`,
    `• Equity After Trade: <code>${fmtTgUsd(p.equityAfter)}</code>`,
    '',
    '🛑 <b>EXIT ANALYSIS</b>',
    `• Exit Reason: ${escTg(t.exitReason)}`,
    `• Stop Loss Price: <code>${fmtTgPrice(t.stopLoss)}</code>`,
    `• Expected Risk: <code>${expectedRisk > 0 ? fmtTgUsd(expectedRisk) : 'N/A'}</code>`,
    `• Actual Loss: <code>${fmtTgUsd(Math.abs(t.pnl))}</code>`,
    `• Slippage: <code>${fmtTgUsd(slip)}</code>`,
    '',
    '🧠 <b>AI TRADE ANALYSIS</b>',
    `• Strategy Used: ${escTg(p.strategyName)}`,
    `• Market Direction: ${escTg(t.regime || 'N/A')}`,
    `• Agent Consensus: ${escTg(p.council ? `${p.council.consensusScore}/100` : `Score ${t.setupScore ?? 'N/A'}`)}`,
    `• Main Contributing Factors: ${escTg(t.exitReason)}`,
    `• Trade Classification: ${escTg(p.classification || 'Unknown')}`,
    '',
    '━━━━━━━━━━━━━━━━━━',
    '🩸💔 <b>LOSS RECORDED</b>'
  ].join('\n');
}

export function formatDailyTradingReportHtml(params: {
  dateLabel: string;
  startingEquity: number;
  closingEquity: number;
  report: PerformanceReport;
  learning?: LearningCenterPayload | null;
}): string {
  const { dateLabel, startingEquity, closingEquity, report, learning } = params;
  const dailyRetPct = startingEquity > 0 ? ((closingEquity - startingEquity) / startingEquity) * 100 : 0;
  const bestTrade = report.avgWinningTrade > 0 ? fmtTgUsd(report.avgWinningTrade) : '$0.00';
  const worstTrade = report.avgLosingTrade > 0 ? fmtTgUsd(-report.avgLosingTrade) : '$0.00';
  const sortedAgents = [...(learning?.agentProfiles || [])].sort((a, b) => b.netPnlContribution - a.netPnlContribution);
  const bestAgent = sortedAgents[0]?.agent || 'N/A';
  const worstAgent = sortedAgents[sortedAgents.length - 1]?.agent || 'N/A';
  const bestStrat = report.byStrategy[0]?.strategyId || 'N/A';
  const topPattern = learning?.discoveredPatterns[0]?.pattern || 'N/A';
  const topMistake = learning?.recentMistakes[0]?.mistakeClass || 'None';

  return [
    '📊 <b>DAILY TRADING REPORT</b>',
    '',
    '━━━━━━━━━━━━━━━━━━',
    '',
    `📅 <b>Date:</b> ${escTg(dateLabel)}`,
    '',
    '💰 <b>PERFORMANCE</b>',
    `• Starting Equity: <code>${fmtTgUsd(startingEquity)}</code>`,
    `• Closing Equity: <code>${fmtTgUsd(closingEquity)}</code>`,
    `• Gross Profit: <code>${fmtTgUsd(report.grossProfit)}</code>`,
    `• Gross Loss: <code>${fmtTgUsd(-report.grossLoss)}</code>`,
    `• Total Fees: <code>${fmtTgUsd(report.totalFeesPaid)}</code>`,
    `• Net P&amp;L: <b>${fmtTgUsd(report.netPnl, true)}</b>`,
    `• Daily Return %: <code>${dailyRetPct >= 0 ? '+' : ''}${dailyRetPct.toFixed(2)}%</code>`,
    '',
    '📈 <b>TRADE STATISTICS</b>',
    `• Total Trades: <code>${report.totalTrades}</code>`,
    `• Winning Trades: <code>${report.winningTrades}</code>`,
    `• Losing Trades: <code>${report.losingTrades}</code>`,
    `• Win Rate: <code>${report.winRate}%</code>`,
    `• Profit Factor: <code>${report.profitFactor}</code>`,
    `• Average Win: <code>${bestTrade}</code>`,
    `• Average Loss: <code>${worstTrade}</code>`,
    `• Best / Worst Avg: <code>${bestTrade} / ${worstTrade}</code>`,
    '',
    '🤖 <b>AI PERFORMANCE</b>',
    `• Best Performing Strategy: ${escTg(bestStrat)}`,
    `• Best Performing Agent: ${escTg(bestAgent)}`,
    `• Worst Performing Agent: ${escTg(worstAgent)}`,
    `• Most Successful Setup: ${escTg(topPattern)}`,
    `• Main Losing Pattern: ${escTg(topMistake)}`,
    '',
    '━━━━━━━━━━━━━━━━━━',
    '🤖 <b>AI TRADING WORKER</b>'
  ].join('\n');
}

export type SystemAlertBadge =
  | '🎯 TAKE PROFIT HIT'
  | '🛑 STOP LOSS HIT'
  | '⚡ NEW TRADE SIGNAL'
  | '🔄 POSITION UPDATED'
  | '💰 PARTIAL PROFIT BOOKED'
  | '📉 PARTIAL LOSS REALIZED'
  | '🚨 RISK LIMIT REACHED'
  | '⛔ TRADING HALTED'
  | '🧠 AGENT DECISION SUMMARY'
  | '📰 IMPORTANT MARKET NEWS'
  | '📊 DAILY PERFORMANCE REPORT'
  | '🏆 DAILY PROFIT SUMMARY'
  | '⚠️ EXECUTION ERROR';

export function formatSystemAlertHtml(badge: SystemAlertBadge, lines: string[]): string {
  return [
    `<b>${badge}</b>`,
    '━━━━━━━━━━━━━━━━━━',
    ...lines.map(l => l),
    '━━━━━━━━━━━━━━━━━━',
    `<i>${fmtTgTime(Date.now())}</i>`
  ].join('\n');
}
