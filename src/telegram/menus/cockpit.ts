import { InlineKeyboard } from 'grammy';
import { escapeTelegramHtml } from '../../notifications/telegram';
import { STRATEGY_CATALOG, sharedStrategyQuarantine } from '../../strategies';
import { StrategyId } from '../../types';
import { CommandCenterDeps, DestructiveActionType } from '../types';

export interface RenderedScreen {
  html: string;
  keyboard: InlineKeyboard;
}

export function renderConfirmScreen(params: {
  title: string;
  detail: string;
  nonce: string;
}): RenderedScreen {
  const html = [
    `⚠️ <b>CONFIRM ACTION REQUIRED</b>`,
    `<b>${escapeTelegramHtml(params.title)}</b>`,
    escapeTelegramHtml(params.detail),
    `<i>Expires in 30 seconds.</i>`
  ].join('\n\n');

  const keyboard = new InlineKeyboard()
    .text('✅ Confirm Action', `nonce:confirm:${params.nonce}`)
    .text('❌ Cancel', `nonce:cancel:${params.nonce}`);

  return { html, keyboard };
}

export function renderMainCockpit(deps: CommandCenterDeps, publicWebAppUrl?: string): RenderedScreen {
  const st = deps.getState();
  const rs = st.riskState;
  const workerState = st.circuitBreakerTriggered
    ? 'LOCKED'
    : st.running
      ? (st.paused ? 'PAUSED' : 'RUNNING')
      : 'STOPPED';
  const mode = st.approvalMode ? 'HITL' : st.shadowMode ? 'SHADOW' : 'PAPER';
  const dailyPnl = rs?.dailyPnl ?? 0;
  const dailyPct = rs?.dailyPnlPercent ?? 0;
  const latency = deps.getFeedLatencyMs ? deps.getFeedLatencyMs() : 0;

  const header = [
    `<b>AETHERQUANT MOBILE COCKPIT</b>`,
    `<pre>` +
      `STATE   : ${workerState} (${mode})\n` +
      `EQUITY  : $${st.equity.toFixed(2)}\n` +
      `DAY PNL : ${dailyPnl >= 0 ? '+' : ''}$${dailyPnl.toFixed(2)} (${dailyPct >= 0 ? '+' : ''}${dailyPct.toFixed(2)}%)\n` +
      `OPEN POS: ${st.positions.length} | LATENCY: ${latency}ms\n` +
      `STRAT   : ${escapeTelegramHtml(st.strategyId)}` +
      `</pre>`
  ].join('\n');

  const kb = new InlineKeyboard()
    .text('📊 Positions', 'menu:positions')
    .text('🎯 Signals & HITL', 'menu:hitl')
    .row()
    .text('⚡ Worker & Risk', 'menu:worker')
    .text('🧠 AI Council & Bias', 'menu:council')
    .row()
    .text('📈 Markets / Scan', 'menu:markets')
    .text('⚙️ Strategies & Config', 'menu:strategies')
    .row()
    .text('🔄 Refresh', 'menu:main')
    .text('🚨 KILL SWITCH', 'ask:KILL_SWITCH');

  if (publicWebAppUrl && publicWebAppUrl.startsWith('https://')) {
    kb.row().webApp('📱 Open Mobile Terminal', publicWebAppUrl);
  }

  return { html: header, keyboard: kb };
}

export function renderPositionsMenu(deps: CommandCenterDeps): RenderedScreen {
  const st = deps.getState();
  const kb = new InlineKeyboard();

  if (st.positions.length === 0) {
    kb.text('🔄 Refresh', 'menu:positions').text('◀️ Back', 'menu:main');
    return {
      html: `<b>📊 OPEN POSITIONS (0)</b>\n<pre>No active positions.\nEquity: $${st.equity.toFixed(2)}</pre>`,
      keyboard: kb
    };
  }

  const lines = st.positions.map(p => {
    const mark = st.priceBySymbol?.[p.symbol] ?? p.entryPrice;
    const side = p.side || 'LONG';
    const pnl = side === 'LONG' ? (mark - p.entryPrice) * p.amount : (p.entryPrice - mark) * p.amount;
    const initRisk = p.initialRisk || Math.max(1e-6, Math.abs(p.entryPrice - (p.stopLoss ?? p.entryPrice * 0.99)));
    const rMult = pnl / (initRisk * p.amount);
    kb.text(`${p.symbol} (${side}) ${pnl >= 0 ? '+' : ''}${rMult.toFixed(2)}R`, `pos:view:${p.symbol}`).row();
    return `${p.symbol} ${side} | Ent ${p.entryPrice.toFixed(2)} -> ${mark.toFixed(2)} | ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} (${rMult.toFixed(2)}R)`;
  });

  kb.text('✂️ Close All (Confirm)', 'ask:CLOSE_ALL').text('◀️ Back', 'menu:main');
  return {
    html: `<b>📊 OPEN POSITIONS (${st.positions.length})</b>\n<pre>${escapeTelegramHtml(lines.join('\n'))}</pre>`,
    keyboard: kb
  };
}

export function renderPositionCard(deps: CommandCenterDeps, symbol: string): RenderedScreen {
  const st = deps.getState();
  const pos = st.positions.find(p => p.symbol.toUpperCase() === symbol.toUpperCase());
  if (!pos) {
    return renderPositionsMenu(deps);
  }
  const mark = st.priceBySymbol?.[pos.symbol] ?? pos.entryPrice;
  const side = pos.side || 'LONG';
  const pnl = side === 'LONG' ? (mark - pos.entryPrice) * pos.amount : (pos.entryPrice - mark) * pos.amount;

  const html = [
    `<b>📌 POSITION: ${escapeTelegramHtml(pos.symbol)} (${side})</b>`,
    `<pre>` +
      `SIZE  : ${pos.amount.toFixed(4)}\n` +
      `ENTRY : ${pos.entryPrice.toFixed(4)}\n` +
      `MARK  : ${mark.toFixed(4)}\n` +
      `PNL   : ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}\n` +
      `SL/TP : ${pos.stopLoss?.toFixed(4) ?? '—'} / ${pos.takeProfit?.toFixed(4) ?? '—'}` +
      `</pre>`
  ].join('\n');

  const kb = new InlineKeyboard()
    .text('🎯 Move SL -> BE', `pos:be:${pos.symbol}`)
    .text('📈 Enable Trail', `pos:trail:${pos.symbol}`)
    .row()
    .text('✂️ Close 50%', `pos:close50:${pos.symbol}`)
    .text('❌ Close 100%', `ask:CLOSE_POSITION:${pos.symbol}`)
    .row()
    .text('📸 Chart Snapshot', `pos:chart:${pos.symbol}`)
    .text('◀️ Back', 'menu:positions');

  return { html, keyboard: kb };
}

export function renderWorkerRiskMenu(deps: CommandCenterDeps): RenderedScreen {
  const st = deps.getState();
  const rc = st.riskConfig;
  const disabled = new Set((st.disabledInstruments || []).map(s => s.toUpperCase()));
  const instruments = ['BTC/USDT', 'XAU/USD', 'ETH/USDT', 'SOL/USDT', 'NIFTY50'];

  const html = [
    `<b>⚡ WORKER &amp; RISK GUARDRAILS</b>`,
    `<pre>` +
      `WORKER      : ${st.running ? (st.paused ? 'PAUSED' : 'RUNNING') : 'STOPPED'}\n` +
      `RISK/TRADE  : ${rc?.riskPerTradePercent ?? 0.5}%\n` +
      `MAX DAY LOSS: -${rc?.maxDailyLossPercent ?? 2.0}%\n` +
      `MAX TRADES  : ${rc?.maxDailyTrades ?? 12}/day` +
      `</pre>`
  ].join('\n');

  const kb = new InlineKeyboard()
    .text('▶️ Start', 'wrk:start')
    .text('⏸️ Pause 1h', 'wrk:pause60')
    .text('⏸️ Pause 4h', 'wrk:pause240')
    .row()
    .text('🛑 Stop', 'wrk:stop')
    .text('🔓 Reset Breaker', 'ask:RESET_CIRCUIT_BREAKER')
    .row()
    .text('Risk -0.25%', 'risk:rpt:-0.25')
    .text('Risk +0.25%', 'risk:rpt:0.25')
    .row()
    .text('MaxDD -0.5%', 'risk:mdl:-0.5')
    .text('MaxDD +0.5%', 'risk:mdl:0.5')
    .row();

  for (let i = 0; i < instruments.length; i++) {
    const sym = instruments[i];
    const dot = disabled.has(sym.toUpperCase()) ? '🔴' : '🟢';
    kb.text(`${dot} ${sym.replace('/USDT', '')}`, `inst:toggle:${sym}`);
    if ((i + 1) % 3 === 0) kb.row();
  }
  kb.row().text('◀️ Back', 'menu:main');

  return { html, keyboard: kb };
}

export function renderStrategiesMenu(deps: CommandCenterDeps): RenderedScreen {
  const st = deps.getState();
  const quarantined = sharedStrategyQuarantine.getQuarantined();
  const learning = deps.getLearningState ? deps.getLearningState() : {};
  const topIds: StrategyId[] = ['sniper_orderflow_smc', 'ema_vwap_liquidity', 'multi_agent_council', 'orderflow_footprint'];

  const html = [
    `<b>⚙️ STRATEGIES &amp; QUANT LEARNING</b>`,
    `<pre>` +
      `ACTIVE     : ${escapeTelegramHtml(st.strategyId)}\n` +
      `QUARANTINE : ${quarantined.length > 0 ? quarantined.map(q => q.strategyId).join(', ') : 'None'}\n` +
      `CHALLENGER : ${learning.latestChallenger?.versionId ?? 'None pending'}` +
      `</pre>`
  ].join('\n');

  const kb = new InlineKeyboard();
  for (let i = 0; i < topIds.length; i++) {
    const id = topIds[i];
    const meta = STRATEGY_CATALOG.find(m => m.id === id);
    const mark = st.strategyId === id ? '✅ ' : '';
    kb.text(`${mark}${meta ? meta.id : id}`, `strat:set:${id}`);
    if (i % 2 === 1) kb.row();
  }
  kb.row()
    .text('✅ Promote Challenger', 'ask:PROMOTE_MODEL')
    .text('↩️ Rollback', 'ask:ROLLBACK_MODEL')
    .row()
    .text('◀️ Back', 'menu:main');

  return { html, keyboard: kb };
}

export function renderMarketsMenu(): RenderedScreen {
  const html = [
    `<b>📈 MARKETS, INDIA INTEL &amp; DEX SHIELD</b>`,
    `Tap an action below, or paste any <b>Solana Mint Address</b> directly in chat for an instant DEX Shield safety audit.`
  ].join('\n\n');

  const kb = new InlineKeyboard()
    .text('🔍 Scan Setups', 'mkt:scan')
    .text('🇮🇳 India Intel', 'mkt:india')
    .row()
    .text('🌐 Macro News', 'mkt:news')
    .text('◀️ Back', 'menu:main');

  return { html, keyboard: kb };
}

export function renderHitlMenu(deps: CommandCenterDeps): RenderedScreen {
  const st = deps.getState();
  const pending = (st.pendingProposals || []).filter(p => p.status === 'PENDING');
  const kb = new InlineKeyboard();

  if (pending.length === 0) {
    kb.text('🔄 Refresh', 'menu:hitl').text('◀️ Back', 'menu:main');
    return {
      html: `<b>🎯 SIGNALS &amp; HITL QUEUE</b>\n<pre>No pending HITL trade proposals.</pre>`,
      keyboard: kb
    };
  }

  const lines = pending.map(p => {
    kb.text(`✅ 100% ${p.symbol}`, `hitl:full:${p.proposalId}`)
      .text(`⚖️ 50%`, `hitl:half:${p.proposalId}`)
      .text(`❌ Skip`, `hitl:skip:${p.proposalId}`)
      .row();
    return `${p.symbol} ${p.side} @ ${p.entryPrice.toFixed(2)} | SL ${p.stopLoss.toFixed(2)} | TP ${p.takeProfit.toFixed(2)} (${p.convictionScore}%)`;
  });

  kb.text('◀️ Back', 'menu:main');
  return {
    html: `<b>🎯 PENDING HITL PROPOSALS (${pending.length})</b>\n<pre>${escapeTelegramHtml(lines.join('\n'))}</pre>`,
    keyboard: kb
  };
}
