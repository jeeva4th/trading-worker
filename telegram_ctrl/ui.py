"""Interactive Telegram Control Panel UI, Command Registration, and Inline Keyboards."""

from __future__ import annotations

import html
import time
from typing import Any

from telegram import BotCommand, InlineKeyboardButton, InlineKeyboardMarkup, MenuButtonWebApp, WebAppInfo

BOT_COMMANDS: list[BotCommand] = [
    BotCommand("panel", "Open Interactive Master Control Dashboard"),
    BotCommand("dashboard", "Open Full Mobile Web Dashboard inside Telegram"),
    BotCommand("status", "Live PnL, mode (LIVE/SHADOW/PAUSED), open risk & health"),
    BotCommand("positions", "Open trades with Breakeven / Trail SL / Close buttons"),
    BotCommand("scan", "Multi-asset Setup Scanner with 1-tap Chart & 2FA Order"),
    BotCommand("orderflow", "Live CVD, Delta, POC, Absorption & Big Trades"),
    BotCommand("india", "India Markets (Nifty/BankNifty), VIX & FII/DII Pulse"),
    BotCommand("brain", "Latest AI Brain macro regime & asset thesis"),
    BotCommand("chart", "Snap live chart with S/R & SL/TP lines (/chart XAU/USD 15m)"),
    BotCommand("perf", "Performance Analytics, Sharpe/Sortino & Equity Curve PNG"),
    BotCommand("strategy", "View & switch active Quant Strategy"),
    BotCommand("alert", "Set custom Price Alert (/alert XAU/USD 2680)"),
    BotCommand("predict", "Multi-Agent Asset Forecasts (/predict BTC/USDT)"),
    BotCommand("dex", "Solana DEX Risk & Pool Rug Scorer (/dex <MINT>)"),
    BotCommand("history", "Recent closed trades with PnL, R-multiple & win/loss"),
    BotCommand("risk", "View & adjust Risk %, Daily Max Loss & Instrument filters"),
    BotCommand("pause", "Pause entries (/pause [15m|30m|1h|2h] or menu)"),
    BotCommand("resume", "Resume new trade entries"),
    BotCommand("approval", "Toggle HITL Approval Mode (AUTO vs ASK_ME_FIRST)"),
    BotCommand("live", "Switch Shadow -> Live mode with security PIN (/live <PIN>)"),
    BotCommand("be", "Move Stop Loss to Breakeven (/be [SYMBOL])"),
    BotCommand("trail", "Trail Stop Loss by % (/trail [SYMBOL] [PCT])"),
    BotCommand("close", "Close single position (/close SYMBOL [50%|100%])"),
    BotCommand("closeall", "Close ALL open positions (with confirmation)"),
    BotCommand("toggle", "Mute/unmute a symbol (/toggle NIFTY50)"),
    BotCommand("ai", "Show active local AI model & provider config"),
    BotCommand("kill", "EMERGENCY Kill Switch (square off all & lock bot)"),
]


def _btn(
    text: str,
    callback_data: str | None = None,
    style: str | None = None,
    url: str | None = None,
    web_app_url: str | None = None,
) -> InlineKeyboardButton:
    kwargs: dict[str, Any] = {}
    if style:
        kwargs["api_kwargs"] = {"style": style}
    if web_app_url:
        return InlineKeyboardButton(text=text, web_app=WebAppInfo(url=web_app_url), **kwargs)
    if url:
        return InlineKeyboardButton(text=text, url=url, **kwargs)
    return InlineKeyboardButton(text=text, callback_data=callback_data, **kwargs)


async def register_bot_commands(bot: Any) -> bool:
    """Register Telegram `/` Menu Button commands cleanly on startup."""
    try:
        await bot.set_my_commands(BOT_COMMANDS)
        return True
    except Exception:
        return False


async def register_webapp_menu_button(bot: Any, chat_id: int | None, https_webapp_url: str) -> bool:
    """Attach a persistent Telegram Chat Menu Button opening the Mobile Dashboard Mini App."""
    if not https_webapp_url or not https_webapp_url.startswith("https://"):
        return False
    try:
        await bot.set_chat_menu_button(
            chat_id=chat_id,
            menu_button=MenuButtonWebApp(text="Dashboard", web_app=WebAppInfo(url=https_webapp_url)),
        )
        return True
    except Exception:
        return False


def _esc(val: Any) -> str:
    return html.escape("" if val is None else str(val))


def _fmt_mode_badge(state: dict[str, Any]) -> str:
    if state.get("circuitBreakerTriggered") or (state.get("riskState") or {}).get("emergencyShutdown"):
        return "🚨 LOCKED / KILL_SWITCH"
    if state.get("paused"):
        if state.get("pauseUntil"):
            rem_min = max(1, int((int(state["pauseUntil"]) - time.time() * 1000) / 60_000))
            return f"⏸️ PAUSED ({rem_min}m left)"
        return "⏸️ PAUSED (SL/TP Guard Active)"
    shadow = state.get("shadowMode", True)
    return "🧪 SHADOW / PAPER" if shadow else "🔴 LIVE CAPITAL"


def build_master_panel(
    state: dict[str, Any],
    brain: dict[str, Any] | None = None,
    macro: dict[str, Any] | None = None,
    webapp_url: str = "",
    dry_run: bool = False,
) -> tuple[str, InlineKeyboardMarkup]:
    """Render concise Master Control Card + 4-row interactive inline keyboard."""
    risk_state = state.get("riskState") or {}
    equity = float(state.get("equity") or 0.0)
    init_bal = float(state.get("initialBalance") or 100000.0) or 100000.0
    day_pnl = float(risk_state.get("dailyPnl") if risk_state.get("dailyPnl") is not None else (float(state.get("realizedPnl") or 0.0) + float(state.get("unrealizedPnl") or 0.0)))
    day_pct = float(risk_state.get("dailyPnlPercent") if risk_state.get("dailyPnlPercent") is not None else ((day_pnl / init_bal) * 100.0))
    # Approximate INR translation for dual scanning convenience alongside native USD account value
    day_inr = day_pnl * 84.0
    heat = float(risk_state.get("portfolioHeatPercent") or 0.0)
    pos_count = len(state.get("positions") or [])
    max_pos = int(state.get("maxConcurrentPositions") or 5)

    macro_rep = (macro or {}).get("report") or (brain or {}).get("macroIntelligence") or {}
    macro_reg = (macro_rep.get("macro_regime") or {}).get("regime")
    tech_reg = (state.get("lastMarketRegime") or {}).get("regime") or (brain or {}).get("regime") or "SCANNING"
    active_regime = f"{macro_reg or tech_reg}"
    approval_on = bool(state.get("approvalMode", False))
    shadow_on = bool(state.get("shadowMode", True))
    paused = bool(state.get("paused", False))
    pending_hitl = len(state.get("pendingProposals") or [])

    banner = "🧪 <b>[DRY-RUN SANDBOX]</b> " if dry_run else ""
    text = (
        f"{banner}🎛️ <b>AetherQuant Command Center</b>\n"
        f"────────────────────────\n"
        f"• <b>State:</b> {_fmt_mode_badge(state)}\n"
        f"• <b>Equity:</b> <code>${equity:,.2f}</code> | <b>Open Risk:</b> <code>{heat:.2f}%</code> ({pos_count}/{max_pos})\n"
        f"• <b>Day PnL:</b> <b>{day_pnl:+,.2f}</b> (<code>{day_pct:+.2f}%</code> | <code>₹{day_inr:+,.0f}</code>)\n"
        f"• <b>Active Regime:</b> <code>{_esc(active_regime)}</code>\n"
        f"• <b>HITL Approval:</b> {'🛡️ ASK_ME_FIRST (ON)' if approval_on else '⚡ AUTO (OFF)'}"
        + (f" · <i>{pending_hitl} pending</i>" if pending_hitl else "")
    )

    pause_label = "▶️ Resume" if paused else "⏸️ Pause"
    pause_cb = "panel:resume" if paused else "panel:pause"
    mode_label = "🧪 Shadow ➔ 🔴 Live" if shadow_on else "🔴 Live ➔ 🧪 Shadow"
    mode_cb = "panel:req_live" if shadow_on else "panel:to_shadow"
    appr_label = "🛡️ Approval: ON" if approval_on else "🛡️ Approval: OFF"

    rows: list[list[InlineKeyboardButton]] = [
        [
            _btn("🔄 Refresh", callback_data="panel:refresh"),
            _btn(f"📊 Positions ({pos_count})", callback_data="panel:positions"),
            _btn("🧠 Brain Brief", callback_data="panel:brain"),
        ],
        [
            _btn("📸 Snap Chart", callback_data="panel:chart"),
            _btn(pause_label, callback_data=pause_cb),
            _btn("⚖️ Risk Controls", callback_data="panel:risk"),
        ],
        [
            _btn(mode_label, callback_data=mode_cb),
            _btn(appr_label, callback_data="panel:toggle_approval", style="success" if approval_on else None),
        ],
        [
            _btn("🧭 Tools & Scanners Hub", callback_data="panel:hub"),
            _btn("🚨 EMERGENCY KILL", callback_data="panel:req_kill", style="danger"),
        ],
    ]

    if webapp_url:
        if webapp_url.startswith("https://"):
            rows.append([_btn("📱 Open Mobile Dashboard", web_app_url=webapp_url, style="success")])
        else:
            rows.append([_btn("📱 Open Dashboard (LAN)", url=webapp_url)])

    return text, InlineKeyboardMarkup(rows)


def build_dashboard_card(https_url: str, lan_url: str) -> tuple[str, InlineKeyboardMarkup]:
    """Build mobile dashboard launcher card with Telegram Mini App & same-Wi-Fi fallback."""
    rows: list[list[InlineKeyboardButton]] = []
    lines = ["📱 <b>AetherQuant Mobile Dashboard Access</b>", "────────────────────────"]
    if https_url and https_url.startswith("https://"):
        lines.append("• <b>Encrypted HTTPS Tunnel:</b> Ready (works anywhere inside Telegram)")
        lines.append("• <b>Security:</b> Signed 6h session token attached exclusively for your User ID")
        rows.append([_btn("📱 Open Mobile Dashboard (In-App)", web_app_url=https_url, style="success")])
        rows.append([_btn("🌐 Open in Mobile Browser", url=https_url)])
    else:
        lines.append("• <b>HTTPS Tunnel:</b> Starting / Unavailable (use same-Wi-Fi LAN below)")

    if lan_url:
        lines.append(f"• <b>Same-Wi-Fi LAN URL:</b> <code>{_esc(lan_url)}</code>")
        if not https_url:
            rows.append([_btn("📶 Open via Home Wi-Fi", url=lan_url)])

    rows.append([_btn("🔙 Back to Control Panel", callback_data="panel:refresh")])
    return "\n".join(lines), InlineKeyboardMarkup(rows)


def build_status_card(state: dict[str, Any], dry_run: bool = False) -> str:
    risk_state = state.get("riskState") or {}
    equity = float(state.get("equity") or 0.0)
    cash = float(state.get("cashBalance") or 0.0)
    realized = float(state.get("realizedPnl") or 0.0)
    unrealized = float(state.get("unrealizedPnl") or 0.0)
    win_rate = float(state.get("winRate") or 0.0)
    trades_cnt = len(state.get("trades") or [])
    pos_cnt = len(state.get("positions") or [])
    disabled = state.get("disabledInstruments") or []

    prefix = "🧪 <b>[DRY-RUN]</b> " if dry_run else ""
    return (
        f"{prefix}📡 <b>System Status & Live Telemetry</b>\n"
        f"• <b>Mode:</b> {_fmt_mode_badge(state)}\n"
        f"• <b>Primary Feed:</b> <code>{_esc(state.get('symbol'))}</code> ({_esc(state.get('timeframe'))}) | Strategy: <i>{_esc(state.get('strategyName'))}</i>\n"
        f"• <b>Equity / Cash:</b> <code>${equity:,.2f}</code> / <code>${cash:,.2f}</code>\n"
        f"• <b>Realized / Unrealized:</b> <code>{realized:+,.2f}</code> / <code>{unrealized:+,.2f}</code>\n"
        f"• <b>Win Rate:</b> <code>{win_rate:.1f}%</code> ({trades_cnt} closed) | <b>Open Positions:</b> {pos_cnt}\n"
        f"• <b>Heat / Daily Trades:</b> {float(risk_state.get('portfolioHeatPercent') or 0):.2f}% / {int(risk_state.get('dailyTradesCount') or 0)}\n"
        f"• <b>Paused Filters:</b> {_esc(', '.join(disabled) if disabled else 'None')}"
    )


def build_positions_view(state: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    positions = list(state.get("positions") or [])
    prices = state.get("priceBySymbol") or {}
    if not positions:
        text = "📭 <b>Open Positions (0)</b>\nNo active positions at this moment."
        kb = InlineKeyboardMarkup([[_btn("🔙 Back to Panel", callback_data="panel:refresh")]])
        return text, kb

    lines = [f"📊 <b>Open Positions ({len(positions)})</b>"]
    rows: list[list[InlineKeyboardButton]] = []
    for idx, p in enumerate(positions[:6]):
        sym = str(p.get("symbol") or "ASSET")
        side = str(p.get("side") or "LONG")
        amt = float(p.get("amount") or 0.0)
        entry = float(p.get("entryPrice") or 0.0)
        mark = float(prices.get(sym) or entry)
        sl = p.get("stopLoss")
        tp = p.get("takeProfit")
        unr = (mark - entry) * amt if side == "LONG" else (entry - mark) * amt
        lines.append(
            f"\n<b>{idx + 1}. {side} {_esc(sym)}</b> (Qty <code>{amt:.4f}</code>)\n"
            f"Entry: <code>{entry:,.2f}</code> · Mark: <code>{mark:,.2f}</code> · uPnL: <b>{unr:+,.2f}</b>\n"
            f"SL: <code>{f'{float(sl):,.2f}' if sl else 'N/A'}</code> · TP: <code>{f'{float(tp):,.2f}' if tp else 'N/A'}</code>"
        )
        rows.append([
            _btn(f"🛡️ {sym} BE", callback_data=f"pos:be:{sym}"),
            _btn("📈 Trail SL", callback_data=f"pos:trail:{sym}"),
        ])
        rows.append([
            _btn("⚖️ Book 50%", callback_data=f"pos:close50:{sym}"),
            _btn("❌ Exit 100%", callback_data=f"pos:req_close100:{sym}", style="danger"),
        ])

    rows.append([
        _btn("💣 Close All Positions", callback_data="pos:req_close_all", style="danger"),
        _btn("🔙 Panel", callback_data="panel:refresh"),
    ])
    return "\n".join(lines), InlineKeyboardMarkup(rows)


def build_brain_brief(state: dict[str, Any], brain: dict[str, Any], macro: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    rep = (macro or {}).get("report") or (brain or {}).get("macroIntelligence") or {}
    mr = rep.get("macro_regime") or {}
    impacts = rep.get("asset_impacts") or {}
    debates = rep.get("debates") or {}
    verdict = (brain or {}).get("verdictPanel") or {}

    lines = [
        f"🧠 <b>AI Brain & Global Macro Brief</b>",
        f"────────────────────────",
        f"• <b>Macro Regime:</b> <code>{_esc(mr.get('regime') or 'TRANSITIONAL')}</code> | CB Stance: <code>{_esc(mr.get('central_bank_stance') or 'NEUTRAL')}</code>",
        f"• <b>Geopolitical Risk:</b> <code>{float(mr.get('geopolitical_risk_score') or 0):.2f}</code> | <b>Shadow Mode:</b> {'ON' if rep.get('shadow_mode', True) else 'OFF'}",
        f"• <b>Brain Verdict ({_esc(brain.get('symbol') or state.get('symbol'))}):</b> <b>{_esc(verdict.get('action') or 'HOLD')}</b> (Score <code>{verdict.get('score', '--')}</code>)",
    ]
    if mr.get("summary"):
        lines.append(f"• <b>Macro Thesis:</b> <i>{_esc(mr['summary'][:260])}</i>")

    for sym in ["XAU/USD", "NIFTY50", "BANKNIFTY", "BTC/USDT"]:
        imp = impacts.get(sym)
        if not imp:
            continue
        deb = debates.get(sym) or {}
        conv = deb.get("adjusted_conviction", imp.get("conviction", 0))
        lines.append(
            f"• <b>{_esc(sym)}:</b> <code>{_esc(imp.get('direction'))}</code> ({float(conv)*100:.0f}%, {_esc(imp.get('time_horizon'))})"
        )

    kb = InlineKeyboardMarkup([
        [_btn("🔄 Refresh Macro Scan", callback_data="brain:refresh"), _btn("📸 Snap Chart", callback_data="panel:chart")],
        [_btn("🔙 Back to Panel", callback_data="panel:refresh")],
    ])
    return "\n".join(lines), kb


def build_risk_view(risk_payload: dict[str, Any], state: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    cfg = risk_payload.get("riskConfig") or state.get("riskConfig") or {}
    st = risk_payload.get("riskState") or state.get("riskState") or {}
    disabled = set(state.get("disabledInstruments") or [])

    text = (
        f"⚖️ <b>Dynamic Risk & Filter Controls</b>\n"
        f"────────────────────────\n"
        f"• <b>Risk / Trade:</b> <code>{cfg.get('riskPerTradePercent', 0.5)}%</code>\n"
        f"• <b>Daily Max Loss Cap:</b> <code>{cfg.get('maxDailyLossPercent', 2.0)}%</code> (Today PnL: <code>{float(st.get('dailyPnlPercent') or 0):.2f}%</code>)\n"
        f"• <b>Max Open Positions:</b> <code>{cfg.get('maxOpenPositions', state.get('maxConcurrentPositions', 5))}</code>\n"
        f"• <b>Max Position Allocation:</b> <code>{cfg.get('maxPositionAllocationPercent', 25)}%</code>\n"
        f"• <b>Paused Instruments:</b> {_esc(', '.join(sorted(disabled)) if disabled else 'None (All Active)')}"
    )

    def _inst_btn(sym: str) -> InlineKeyboardButton:
        is_off = sym in disabled
        return _btn(f"{'⏸️' if is_off else '✅'} {sym}", callback_data=f"risk:inst:{sym}")

    kb = InlineKeyboardMarkup([
        [
            _btn("Risk 0.25%", callback_data="risk:set_rpt:0.25"),
            _btn("Risk 0.50%", callback_data="risk:set_rpt:0.5"),
            _btn("Risk 1.00%", callback_data="risk:set_rpt:1.0"),
        ],
        [
            _btn("MaxLoss 1%", callback_data="risk:set_mdl:1.0"),
            _btn("MaxLoss 2%", callback_data="risk:set_mdl:2.0"),
            _btn("MaxLoss 3%", callback_data="risk:set_mdl:3.0"),
        ],
        [
            _btn("MaxPos 3", callback_data="risk:set_mpos:3"),
            _btn("MaxPos 5", callback_data="risk:set_mpos:5"),
            _btn("MaxPos 8", callback_data="risk:set_mpos:8"),
        ],
        [_inst_btn("XAU/USD"), _inst_btn("NIFTY50"), _inst_btn("BTC/USDT")],
        [_inst_btn("BANKNIFTY"), _inst_btn("CRUDEOIL"), _inst_btn("ETH/USDT")],
        [_btn("🔙 Back to Panel", callback_data="panel:refresh")],
    ])
    return text, kb


def build_confirmation_card(token: str, title: str, summary: str, ttl_sec: int = 30) -> tuple[str, InlineKeyboardMarkup]:
    text = (
        f"⚠️ <b>2-Step Security Confirmation</b>\n"
        f"<b>Action:</b> {_esc(title)}\n"
        f"<b>Details:</b> {_esc(summary)}\n"
        f"<i>Auto-expires in {ttl_sec}s if not confirmed.</i>"
    )
    kb = InlineKeyboardMarkup([
        [
            _btn("✅ Confirm", callback_data=f"cfm:yes:{token}", style="success"),
            _btn("❌ Cancel", callback_data=f"cfm:no:{token}", style="danger"),
        ]
    ])
    return text, kb


def build_hitl_trade_card(proposal: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    sym = str(proposal.get("symbol") or "ASSET")
    side = str(proposal.get("side") or "LONG")
    tf = str(proposal.get("timeframe") or "15m")
    entry = float(proposal.get("entryPrice") or 0)
    sl = float(proposal.get("stopLoss") or 0)
    tp = float(proposal.get("takeProfit") or 0)
    risk = abs(entry - sl)
    reward = abs(tp - entry)
    rr = (reward / risk) if risk > 0 else 2.0
    score = proposal.get("convictionScore", 80)
    expires_ms = int(proposal.get("expiresAtMs") or (time.time() * 1000 + 90_000))
    rem_s = max(0, int((expires_ms - time.time() * 1000) / 1000))
    pid = str(proposal.get("proposalId"))

    text = (
        f"🛡️ <b>HITL TRADE APPROVAL REQUIRED</b>\n"
        f"<b>{_esc(sym)}</b> · <b>{side}</b> ({_esc(tf)}) | <b>Score:</b> <code>{score}/100</code>\n"
        f"📍 <b>Entry:</b> <code>{entry:,.2f}</code> | 🛑 <b>SL:</b> <code>{sl:,.2f}</code> | 🎯 <b>TP:</b> <code>{tp:,.2f}</code> (<code>1:{rr:.2f} R:R</code>)\n"
        f"🌐 <b>Catalyst:</b> <i>{_esc(proposal.get('macroCatalyst') or 'N/A')}</i>\n"
        f"⚖️ <b>Debate:</b> <i>{_esc(proposal.get('debateSummary') or 'N/A')}</i>\n"
        f"⏱️ <b>Stale-Signal Guard:</b> Expires in <code>{rem_s}s</code>"
    )
    kb = InlineKeyboardMarkup([
        [
            _btn("✅ Execute Full", callback_data=f"hitl:FULL:{pid}", style="success"),
            _btn("⚖️ Execute 50% Size", callback_data=f"hitl:HALF:{pid}"),
        ],
        [
            _btn("❌ Skip Trade", callback_data=f"hitl:SKIP:{pid}", style="danger"),
        ],
    ])
    return text, kb


def build_tools_hub(state: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    alerts_hint = ""
    strat = state.get("strategyName") or state.get("strategyId") or "Active Strategy"
    text = (
        f"🧭 <b>AetherQuant Pro Tools & Scanners Hub</b>\n"
        f"────────────────────────\n"
        f"• <b>Active Engine:</b> <i>{_esc(strat)}</i>\n"
        f"• Tap any tool below to update live in place, or use slash commands like "
        f"<code>/scan</code>, <code>/orderflow</code>, <code>/india</code>, <code>/perf</code>, "
        f"<code>/alert XAU/USD 2680</code>, <code>/buy XAU/USD</code>, <code>/dex &lt;MINT&gt;</code>.{alerts_hint}"
    )
    kb = InlineKeyboardMarkup([
        [
            _btn("🔍 Setup Scanner", callback_data="hub:scan"),
            _btn("🌊 Order Flow", callback_data="hub:orderflow"),
            _btn("🇮🇳 India & FII", callback_data="hub:india"),
        ],
        [
            _btn("📊 Perf & Curve", callback_data="hub:perf"),
            _btn("🧩 Strategy", callback_data="hub:strategy"),
            _btn("🔔 Price Alerts", callback_data="hub:alerts"),
        ],
        [
            _btn("🔮 Predictions", callback_data="hub:predict"),
            _btn("🚀 5-Repo SuperBrain", callback_data="hub:superbrain"),
            _btn("🛡️ HITL Queue", callback_data="hub:hitl"),
        ],
        [
            _btn("📋 Recent Trades", callback_data="hub:history"),
            _btn("🧬 Self-Learn", callback_data="hub:learn"),
            _btn("🤖 AI Brain", callback_data="hub:ai"),
        ],
        [
            _btn("⏸️ Timed Pause", callback_data="hub:pause_menu"),
            _btn("🔙 Back to Main Panel", callback_data="panel:refresh"),
        ],
    ])
    return text, kb


def build_pause_menu(state: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    """Build quick timed-pause selector (SL/TP protection stays active)."""
    paused = bool(state.get("paused", False))
    status = "⏸️ Currently PAUSED" if paused else "▶️ Currently ACTIVE"
    text = (
        f"⏸️ <b>Timed Pause Control</b>\n"
        f"────────────────────────\n"
        f"• <b>Status:</b> {status}\n"
        f"• Pauses <i>new</i> entries only — existing SL/TP guards remain active."
    )
    kb = InlineKeyboardMarkup([
        [
            _btn("15 min", callback_data="pause:dur:15"),
            _btn("30 min", callback_data="pause:dur:30"),
            _btn("1 hour", callback_data="pause:dur:60"),
        ],
        [
            _btn("2 hours", callback_data="pause:dur:120"),
            _btn("4 hours", callback_data="pause:dur:240"),
            _btn("Indefinite", callback_data="pause:dur:0"),
        ],
        [
            _btn("▶️ Resume Now", callback_data="panel:resume", style="success"),
            _btn("🔙 Back to Panel", callback_data="panel:refresh"),
        ],
    ])
    return text, kb


def build_history_view(history_payload: dict[str, Any], state: dict[str, Any] | None = None) -> tuple[str, InlineKeyboardMarkup]:
    """Render the most recent closed trades with PnL ($ and INR) and exit reasons."""
    trades = list(history_payload.get("trades") or (state or {}).get("trades") or [])
    recent = list(reversed(trades[-10:]))
    wins = sum(1 for t in trades if float(t.get("pnl") or t.get("realizedPnl") or 0.0) > 0)
    losses = sum(1 for t in trades if float(t.get("pnl") or t.get("realizedPnl") or 0.0) < 0)
    total_pnl = sum(float(t.get("pnl") or t.get("realizedPnl") or 0.0) for t in trades)
    wr = (wins / max(1, wins + losses)) * 100.0 if (wins + losses) else 0.0

    lines = [
        "📋 <b>Recent Closed Trades</b>",
        "────────────────────────",
        f"• <b>Total:</b> <code>{len(trades)}</code> ({wins}W / {losses}L · WR <code>{wr:.1f}%</code>)",
        f"• <b>Cumulative PnL:</b> <b>{total_pnl:+,.2f}</b> (<code>₹{total_pnl * 84.0:+,.0f}</code>)",
    ]
    if not recent:
        lines.append("\n<i>No closed trades recorded yet.</i>")
    else:
        lines.append("")
        for idx, t in enumerate(recent, 1):
            sym = _esc(t.get("symbol") or "ASSET")
            side = _esc(str(t.get("side") or t.get("direction") or "LONG").upper())
            pnl = float(t.get("pnl") or t.get("realizedPnl") or 0.0)
            r_mult = t.get("rMultiple")
            r_txt = f" · <code>{float(r_mult):+.2f}R</code>" if r_mult is not None else ""
            reason = _esc(str(t.get("exitReason") or t.get("reason") or "Exit")[:32])
            icon = "🟢" if pnl >= 0 else "🔴"
            lines.append(f"{icon} <b>{idx}. {side} {sym}</b>: <b>{pnl:+,.2f}</b>{r_txt} <i>({reason})</i>")

    kb = InlineKeyboardMarkup([
        [
            _btn("📊 Equity Curve PNG", callback_data="tool:eq_curve"),
            _btn("🔄 Refresh", callback_data="hub:history"),
        ],
        [
            _btn("🧭 Tools Hub", callback_data="panel:hub"),
            _btn("🔙 Panel", callback_data="panel:refresh"),
        ],
    ])
    return "\n".join(lines), kb


def build_scan_view(scan_payload: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    tf = str(scan_payload.get("timeframe") or "15m")
    mkt = str(scan_payload.get("market") or "ALL")
    setups = list(scan_payload.get("setups") or [])[:5]
    if not setups:
        return (
            f"🔍 <b>Setup Scanner ({_esc(mkt)} · {_esc(tf)})</b>\nNo active high-score setups returned.",
            InlineKeyboardMarkup([[_btn("🔄 Rescan", callback_data="hub:scan"), _btn("🔙 Hub", callback_data="panel:hub")]]),
        )
    lines = [f"🔍 <b>Top Ranked Trade Setups ({_esc(mkt)} · {_esc(tf)})</b>", "────────────────────────"]
    rows: list[list[InlineKeyboardButton]] = []
    for s in setups:
        sym = str(s.get("symbol") or "ASSET")
        px = float(s.get("price") or 0)
        sig = (s.get("signal") or {}).get("type") or "HOLD"
        diag = s.get("diagnostics") or {}
        sc = diag.get("score", 0)
        qual = diag.get("entryQuality") or "SCAN"
        sl = diag.get("suggestedStopLoss")
        tp = diag.get("suggestedTakeProfit")
        cur = "₹" if any(k in sym for k in ("NIFTY", "SENSEX")) else "$"
        lines.append(
            f"• <b>{_esc(sym)}</b> ({_esc(sig)}) — Score <b>{sc}/100</b> [{_esc(qual)}]\n"
            f"  Px: <code>{cur}{px:,.2f}</code>"
            + (f" | SL: <code>{float(sl):,.2f}</code> · TP: <code>{float(tp):,.2f}</code>" if sl and tp else "")
        )
        rows.append([
            _btn(f"📈 {sym}", callback_data=f"tool:chart:{sym}"),
            _btn(f"🟢 Buy {sym}", callback_data=f"tool:req_buy:{sym}", style="success"),
            _btn(f"🔴 Sell {sym}", callback_data=f"tool:req_sell:{sym}", style="danger"),
        ])
    rows.append([_btn("🔄 Rescan", callback_data="hub:scan"), _btn("🔙 Tools Hub", callback_data="panel:hub")])
    return "\n".join(lines), InlineKeyboardMarkup(rows)


def build_orderflow_view(of_payload: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    snap = of_payload.get("snapshot") or {}
    sym = str(of_payload.get("symbol") or snap.get("symbol") or "BTC/USDT")
    if not snap:
        return (
            f"🌊 <b>Order Flow ({_esc(sym)})</b>\nSnapshot unavailable right now.",
            InlineKeyboardMarkup([[_btn("🔄 Retry", callback_data=f"hub:of:{sym}"), _btn("🔙 Hub", callback_data="panel:hub")]]),
        )
    cvd = float(snap.get("cvd") or snap.get("cumulativeDelta") or 0)
    delta_pct = float(snap.get("deltaPercent") or snap.get("imbalancePercent") or 0)
    imb = float(snap.get("imbalanceRatio") or snap.get("bookImbalance") or 1.0)
    poc = float(snap.get("pocPrice") or snap.get("poc") or 0)
    bias = str(snap.get("bias") or snap.get("regime") or "NEUTRAL")
    big_cnt = int(snap.get("bigTradesCount") or len(snap.get("bigTrades") or []))
    src = str(snap.get("source") or "live")

    text = (
        f"🌊 <b>Order Flow & Microstructure ({_esc(sym)})</b>\n"
        f"────────────────────────\n"
        f"• <b>Bias:</b> <code>{_esc(bias)}</code> (Source: <i>{_esc(src)}</i>)\n"
        f"• <b>CVD / Delta %:</b> <code>{cvd:+,.1f}</code> | <code>{delta_pct:+.1f}%</code>\n"
        f"• <b>Book Imbalance:</b> <code>{imb:.2f}x</code> | <b>POC:</b> <code>{poc:,.2f}</code>\n"
        f"• <b>Institutional Big Trades:</b> <code>{big_cnt}</code>"
    )
    kb = InlineKeyboardMarkup([
        [
            _btn("🔄 Refresh Flow", callback_data=f"hub:of:{sym}"),
            _btn("📈 Snap Chart", callback_data=f"tool:chart:{sym}"),
        ],
        [
            _btn("XAU/USD", callback_data="hub:of:XAU/USD"),
            _btn("BTC/USDT", callback_data="hub:of:BTC/USDT"),
            _btn("NIFTY50", callback_data="hub:of:NIFTY50"),
        ],
        [_btn("🔙 Tools Hub", callback_data="panel:hub")],
    ])
    return text, kb


def build_india_view(india_payload: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    ov = india_payload.get("overview") or {}
    inst = india_payload.get("institutional") or {}
    deriv = india_payload.get("derivatives") or {}

    indices = list(ov.get("indices") or [])[:4]
    vix = ov.get("vix") or {}
    fii = inst.get("fiiNetCr")
    dii = inst.get("diiNetCr")
    pcr = deriv.get("pcr")
    max_pain = deriv.get("maxPain")

    lines = ["🇮🇳 <b>India Markets, FII/DII & F&O Pulse</b>", "────────────────────────"]
    for idx in indices:
        sym = idx.get("symbol") or idx.get("name") or "INDEX"
        px = float(idx.get("price") or idx.get("last") or 0)
        chg = float(idx.get("changePercent") or idx.get("pctChange") or 0)
        lines.append(f"• <b>{_esc(sym)}:</b> <code>₹{px:,.2f}</code> (<code>{chg:+.2f}%</code>)")
    if vix:
        lines.append(f"• <b>INDIA VIX:</b> <code>{vix.get('value', '--')}</code> ({_esc(vix.get('regime', ''))})")
    if fii is not None or dii is not None:
        lines.append(f"• <b>FII / DII Net (Cr):</b> <code>₹{fii or 0:+,.1f} Cr</code> / <code>₹{dii or 0:+,.1f} Cr</code>")
    if pcr is not None:
        lines.append(f"• <b>NIFTY PCR:</b> <code>{float(pcr):.2f}</code> | <b>Max Pain:</b> <code>₹{max_pain or '--'}</code>")

    kb = InlineKeyboardMarkup([
        [
            _btn("📈 NIFTY50 Chart", callback_data="tool:chart:NIFTY50"),
            _btn("📈 BANKNIFTY Chart", callback_data="tool:chart:BANKNIFTY"),
        ],
        [
            _btn("🔄 Refresh India", callback_data="hub:india"),
            _btn("🔙 Tools Hub", callback_data="panel:hub"),
        ],
    ])
    return "\n".join(lines), kb


def build_perf_view(perf_payload: dict[str, Any], rejections_payload: dict[str, Any] | None = None) -> tuple[str, InlineKeyboardMarkup]:
    rep = perf_payload.get("report") or {}
    rejs = list((rejections_payload or {}).get("rejections") or [])[:3]
    text_lines = [
        "📊 <b>Performance Analytics & Risk Attribution</b>",
        "────────────────────────",
        f"• <b>Trades:</b> {rep.get('totalTrades', 0)} ({rep.get('winningTrades', 0)}W / {rep.get('losingTrades', 0)}L) · <b>Win Rate:</b> <code>{float(rep.get('winRate') or 0):.1f}%</code>",
        f"• <b>Net PnL:</b> <b>{float(rep.get('netPnl') or 0):+,.2f}</b> (<code>{float(rep.get('netPnlPercent') or 0):+.2f}%</code>)",
        f"• <b>Profit Factor:</b> <code>{rep.get('profitFactor', 0)}</code> · <b>Sharpe / Sortino:</b> <code>{rep.get('sharpeRatio', 0)}</code> / <code>{rep.get('sortinoRatio', 0)}</code>",
        f"• <b>Max Drawdown:</b> <code>{rep.get('maxDrawdownPercent', 0)}%</code> | <b>Orders / Rejected:</b> {perf_payload.get('ordersCount', 0)} / {perf_payload.get('rejectionsCount', 0)}",
    ]
    if rejs:
        text_lines.append("\n<b>Recent Guard Rejections:</b>")
        for r in rejs:
            rsn = (r.get("reasons") or [r.get("reason") or "Filtered"])[0]
            text_lines.append(f"• {_esc(r.get('symbol'))} ({_esc(r.get('action'))}): <i>{_esc(str(rsn)[:90])}</i>")

    kb = InlineKeyboardMarkup([
        [
            _btn("📸 Send Equity Curve PNG", callback_data="tool:eq_curve"),
            _btn("🔄 Refresh", callback_data="hub:perf"),
        ],
        [_btn("🔙 Tools Hub", callback_data="panel:hub")],
    ])
    return "\n".join(text_lines), kb


def build_strategy_view(strategies_payload: dict[str, Any], state: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    active_id = str(state.get("strategyId") or "")
    items = list(strategies_payload.get("strategies") or [])[:6]
    text = (
        f"🧩 <b>Quant Strategy Selector</b>\n"
        f"<b>Active:</b> <code>{_esc(state.get('strategyName') or active_id)}</code>\n"
        f"Tap a strategy below to switch live:"
    )
    rows: list[list[InlineKeyboardButton]] = []
    for s in items:
        sid = str(s.get("id") or "")
        name = str(s.get("name") or sid)
        mark = "✅ " if sid == active_id else ""
        rows.append([_btn(f"{mark}{name}", callback_data=f"tool:set_strat:{sid}", style="success" if sid == active_id else None)])
    rows.append([_btn("🔙 Tools Hub", callback_data="panel:hub")])
    return text, InlineKeyboardMarkup(rows)


def build_alerts_view(alerts: list[dict[str, Any]]) -> tuple[str, InlineKeyboardMarkup]:
    lines = ["🔔 <b>Active Price Target Alerts</b>", "────────────────────────"]
    rows: list[list[InlineKeyboardButton]] = []
    if not alerts:
        lines.append("No active alerts.\nUse <code>/alert XAU/USD 2680</code> or ask in chat: <i>Alert me if Gold hits 2680</i>.")
    else:
        for a in alerts[:6]:
            aid = str(a.get("id"))
            lines.append(
                f"• <b>{_esc(a.get('symbol'))}</b> {a.get('condition')} <code>{float(a.get('targetPrice') or 0):,.2f}</code>"
            )
            rows.append([_btn(f"🗑️ Remove {a.get('symbol')} {a.get('targetPrice')}", callback_data=f"tool:del_alert:{aid}")])
    rows.append([_btn("🔄 Refresh", callback_data="hub:alerts"), _btn("🔙 Tools Hub", callback_data="panel:hub")])
    return "\n".join(lines), InlineKeyboardMarkup(rows)


def build_predictions_view(pred_payload: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    preds = list(pred_payload.get("predictions") or [])[:6]
    lines = ["🔮 <b>Multi-Agent Asset Predictions</b>", "────────────────────────"]
    if not preds:
        lines.append("No predictions available right now.")
    for p in preds:
        sym = str(p.get("symbol") or "")
        dir_ = str(p.get("direction") or "NEUTRAL")
        conf = p.get("confidence", 0)
        tgt = p.get("targetPrice") or p.get("projectedPrice")
        lines.append(
            f"• <b>{_esc(sym)}:</b> <code>{_esc(dir_)}</code> ({conf}%)"
            + (f" → Target <code>{float(tgt):,.2f}</code>" if tgt else "")
        )
    kb = InlineKeyboardMarkup([[_btn("🔄 Refresh", callback_data="hub:predict"), _btn("🔙 Hub", callback_data="panel:hub")]])
    return "\n".join(lines), kb


def build_learning_view(learn_payload: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    text = (
        f"🧬 <b>Self-Learning & Champion-Challenger Center</b>\n"
        f"────────────────────────\n"
        f"• <b>Champion Model:</b> <code>{_esc(learn_payload.get('championVersionId') or 'default')}</code> (Score: <code>{learn_payload.get('championScore', '--')}</code>)\n"
        f"• <b>Experiments Run:</b> {learn_payload.get('totalExperiments', 0)} | <b>Challengers:</b> {learn_payload.get('challengersCount', 0)}"
    )
    kb = InlineKeyboardMarkup([
        [_btn("🧪 Run OOS Experiment", callback_data="tool:run_learn"), _btn("🔙 Hub", callback_data="panel:hub")],
    ])
    return text, kb


def build_dex_view(dex_payload: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    text = (
        f"🪙 <b>Solana DEX Risk & Pool Report</b>\n"
        f"────────────────────────\n"
        f"• <b>Token:</b> <b>{_esc(dex_payload.get('symbol') or dex_payload.get('name') or 'TOKEN')}</b> (<code>{_esc(str(dex_payload.get('mint') or '')[:14])}...</code>)\n"
        f"• <b>Safety Score:</b> <code>{dex_payload.get('safetyScore', '--')}/100</code> | <b>Risk:</b> <code>{_esc(dex_payload.get('riskLevel') or 'UNKNOWN')}</code>\n"
        f"• <b>Liquidity USD:</b> <code>${float(dex_payload.get('liquidityUsd') or 0):,.0f}</code>"
    )
    kb = InlineKeyboardMarkup([[_btn("🔙 Panel", callback_data="panel:refresh")]])
    return text, kb


def build_superbrain_view(payload: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    dec = payload.get("decision") or {}
    if not dec:
        return (
            "🚀 <b>5-Repo SuperBrain Ensemble</b>\nUnavailable right now.",
            InlineKeyboardMarkup([[_btn("🔄 Retry", callback_data="hub:superbrain"), _btn("🔙 Hub", callback_data="panel:hub")]]),
        )
    q = dec.get("qlib_alpha") or {}
    rv = dec.get("research_verdict") or {}
    ex = dec.get("exit_plan") or {}
    vetoes = dec.get("veto_reasons") or []
    text = (
        f"🚀 <b>5-Repo SuperBrain Ensemble ({_esc(dec.get('symbol'))} · {_esc(dec.get('timeframe'))})</b>\n"
        f"────────────────────────\n"
        f"• <b>Consensus:</b> <b>{_esc(dec.get('final_action'))}</b> (Score <code>{dec.get('ensemble_score', 0)}/100</code> | Size <code>{dec.get('approved_size_pct', 0)}%</code>)\n"
        f"• <b>Live Gate:</b> <code>{_esc(dec.get('live_action'))}</code> ({'SHADOW=ON' if dec.get('shadow_mode', True) else 'LIVE'})\n"
        f"• <b>Qlib Alpha158:</b> <code>{float(q.get('alpha_score') or 0):+.3f}</code> ({_esc(q.get('model_backend'))})\n"
        f"• <b>TradingAgents:</b> <code>{_esc(rv.get('direction'))}</code> ({float(rv.get('conviction') or 0)*100:.0f}%) | <b>Regime:</b> <code>{_esc(dec.get('regime'))}</code>\n"
        f"• <b>Freqtrade Smart Exit:</b> SL <code>{ex.get('stop_loss', '--')}</code> · TP1 <code>{ex.get('take_profit_tier1', '--')}</code> · Trail <code>{ex.get('trailing_stop_offset_pct', '--')}%</code>"
        + (f"\n• <b>Veto:</b> <i>{_esc('; '.join(vetoes[:2]))}</i>" if vetoes else "")
    )
    kb = InlineKeyboardMarkup([
        [_btn("🔄 Re-Evaluate", callback_data="hub:superbrain"), _btn("📈 Chart", callback_data=f"tool:chart:{dec.get('symbol')}")],
        [_btn("🔙 Tools Hub", callback_data="panel:hub")],
    ])
    return text, kb
