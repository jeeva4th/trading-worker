"""Command, Callback, HITL, Chart, and NLP Action Router (`telegram_ctrl/actions.py`)."""

from __future__ import annotations

import html
import re
from typing import Any

from telegram import Update
from telegram.constants import ChatAction, ParseMode
from telegram.error import BadRequest
from telegram.ext import (
    Application,
    CallbackQueryHandler,
    CommandHandler,
    ContextTypes,
    MessageHandler,
    filters,
)

from telegram_ctrl.alerts import PriceAlertManager
from telegram_ctrl.chart_renderer import render_chart_png, render_equity_curve_png
from telegram_ctrl.config import TelegramControlConfig
from telegram_ctrl.control_bus import ControlBusProtocol
from telegram_ctrl.nlp_router import (
    BotControlIntent,
    classify_natural_language_intent,
    split_telegram_chunks,
)
from telegram_ctrl.notifier import PriorityNotificationEngine
from telegram_ctrl.security import (
    AuditLogger,
    OwnerSecurityMiddleware,
    PendingConfirmationStore,
    resolve_dashboard_secret,
    sign_mobile_dashboard_token,
)
from telegram_ctrl.tunnel import MobileTunnelManager
from telegram_ctrl.ui import (
    build_alerts_view,
    build_brain_brief,
    build_confirmation_card,
    build_dashboard_card,
    build_dex_view,
    build_history_view,
    build_hitl_trade_card,
    build_india_view,
    build_learning_view,
    build_master_panel,
    build_orderflow_view,
    build_pause_menu,
    build_perf_view,
    build_positions_view,
    build_predictions_view,
    build_risk_view,
    build_scan_view,
    build_status_card,
    build_strategy_view,
    build_superbrain_view,
    build_tools_hub,
    register_webapp_menu_button,
)


def _esc(val: Any) -> str:
    return html.escape("" if val is None else str(val))


class TelegramControlRouter:
    """Wires security, in-place inline dashboards, HITL approvals, and NLP chat."""

    def __init__(
        self,
        config: TelegramControlConfig,
        bus: ControlBusProtocol,
        security: OwnerSecurityMiddleware,
        confirmations: PendingConfirmationStore,
        audit: AuditLogger,
        notifier: PriorityNotificationEngine | None = None,
        tunnel: MobileTunnelManager | None = None,
    ):
        self.config = config
        self.bus = bus
        self.security = security
        self.confirmations = confirmations
        self.audit = audit
        self.notifier = notifier
        self.tunnel = tunnel
        self.alerts = PriceAlertManager(config.data_dir)

    def register_handlers(self, app: Application) -> None:
        app.add_handler(CommandHandler(["start", "panel", "help"], self.cmd_panel))
        app.add_handler(CommandHandler(["dashboard", "app", "web", "terminal"], self.cmd_dashboard))
        app.add_handler(CommandHandler("status", self.cmd_status))
        app.add_handler(CommandHandler("positions", self.cmd_positions))
        app.add_handler(CommandHandler("scan", self.cmd_scan))
        app.add_handler(CommandHandler(["orderflow", "of"], self.cmd_orderflow))
        app.add_handler(CommandHandler("india", self.cmd_india))
        app.add_handler(CommandHandler(["perf", "performance", "history"], self.cmd_perf))
        app.add_handler(CommandHandler(["superbrain", "ensemble"], self.cmd_superbrain))
        app.add_handler(CommandHandler("strategy", self.cmd_strategy))
        app.add_handler(CommandHandler(["alert", "alerts"], self.cmd_alert))
        app.add_handler(CommandHandler("predict", self.cmd_predict))
        app.add_handler(CommandHandler("learn", self.cmd_learn))
        app.add_handler(CommandHandler("dex", self.cmd_dex))
        app.add_handler(CommandHandler("buy", self.cmd_buy_sell))
        app.add_handler(CommandHandler("sell", self.cmd_buy_sell))
        app.add_handler(CommandHandler("brain", self.cmd_brain))
        app.add_handler(CommandHandler("chart", self.cmd_chart))
        app.add_handler(CommandHandler("risk", self.cmd_risk))
        app.add_handler(CommandHandler("pause", self.cmd_pause))
        app.add_handler(CommandHandler("resume", self.cmd_resume))
        app.add_handler(CommandHandler("approval", self.cmd_approval))
        app.add_handler(CommandHandler("live", self.cmd_live))
        app.add_handler(CommandHandler("kill", self.cmd_kill))
        app.add_handler(CommandHandler("sl", self.cmd_sl))
        app.add_handler(CommandHandler("tp", self.cmd_tp))
        app.add_handler(CommandHandler("be", self.cmd_be))
        app.add_handler(CommandHandler("trail", self.cmd_trail))
        app.add_handler(CommandHandler("close", self.cmd_close))
        app.add_handler(CommandHandler("closeall", self.cmd_closeall))
        app.add_handler(CommandHandler("toggle", self.cmd_toggle_symbol))
        app.add_handler(CommandHandler("mute", self.cmd_toggle_symbol))
        app.add_handler(CommandHandler("unmute", self.cmd_toggle_symbol))
        app.add_handler(CommandHandler("ai", self.cmd_ai_status))
        app.add_handler(CommandHandler("history", self.cmd_history))
        app.add_handler(CommandHandler("hitl", self.cmd_hitl))
        app.add_handler(CallbackQueryHandler(self.handle_callback))
        app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, self.handle_free_text))

    def _ids(self, update: Update) -> tuple[int | None, int | None]:
        uid = update.effective_user.id if update.effective_user else None
        cid = update.effective_chat.id if update.effective_chat else None
        return uid, cid

    async def _safe_edit(self, query: Any, text: str, reply_markup: Any = None) -> None:
        try:
            await query.edit_message_text(
                text=text[:4090],
                parse_mode=ParseMode.HTML,
                reply_markup=reply_markup,
            )
        except BadRequest as exc:
            if "message is not modified" in str(exc).lower():
                return
            raise

    async def _mobile_urls(self, uid: int | None) -> tuple[str, str]:
        if not self.tunnel:
            base = self.config.webapp_url or ""
            return base, ""
        https_base = await self.tunnel.ensure_started(wait_timeout_sec=10.0)
        lan_base = self.tunnel.get_lan_url()
        secret = resolve_dashboard_secret(self.config.data_dir)
        token = sign_mobile_dashboard_token(secret, uid, ttl_sec=21600)
        https_auth = self.tunnel.build_authenticated_url(https_base, token) if https_base else ""
        lan_auth = self.tunnel.build_authenticated_url(lan_base, token) if lan_base else ""
        return https_auth, lan_auth

    async def cmd_dashboard(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/dashboard"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        if cid is not None:
            await context.bot.send_chat_action(chat_id=cid, action=ChatAction.TYPING)
        https_url, lan_url = await self._mobile_urls(uid)
        if https_url:
            await register_webapp_menu_button(context.bot, cid, https_url)
        text, kb = build_dashboard_card(https_url, lan_url)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "OPEN_DASHBOARD", "HTTPS" if https_url else "LAN")

    async def cmd_panel(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/panel"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        state = await self.bus.get_status()
        brain = await self.bus.get_brain(state.get("symbol"), state.get("timeframe"))
        macro = await self.bus.get_macro_intel(False)
        https_url, lan_url = await self._mobile_urls(uid)
        if https_url:
            await register_webapp_menu_button(context.bot, cid, https_url)
        text, kb = build_master_panel(
            state,
            brain=brain,
            macro=macro,
            webapp_url=https_url or lan_url,
            dry_run=self.bus.is_dry_run,
        )
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "OPEN_PANEL", "OK")

    async def cmd_status(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/status"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        state = await self.bus.get_status()
        await update.message.reply_text(
            build_status_card(state, dry_run=self.bus.is_dry_run),
            parse_mode=ParseMode.HTML,
        )
        self.audit.record("COMMAND", uid, cid, raw, "STATUS", "OK")

    async def cmd_positions(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/positions"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        state = await self.bus.get_status()
        text, kb = build_positions_view(state)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "POSITIONS", "OK")

    async def cmd_brain(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/brain"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        state = await self.bus.get_status()
        brain = await self.bus.get_brain(state.get("symbol"), state.get("timeframe"))
        macro = await self.bus.get_macro_intel(False)
        text, kb = build_brain_brief(state, brain, macro)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "BRAIN_BRIEF", "OK")

    async def cmd_chart(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/chart"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        args = context.args or []
        sym = args[0].upper() if len(args) >= 1 else None
        tf = args[1].lower() if len(args) >= 2 else None
        if cid is not None:
            await context.bot.send_chat_action(chat_id=cid, action=ChatAction.UPLOAD_PHOTO)
        chart_data = await self.bus.get_chart_data(sym, tf)
        png = await render_chart_png(chart_data)
        pos = chart_data.get("position")
        pos_note = f"\nActive {pos.get('side')} | SL: {pos.get('stopLoss')} | TP: {pos.get('takeProfit')}" if pos else ""
        caption = f"📈 <b>{_esc(chart_data.get('symbol'))} ({_esc(chart_data.get('timeframe'))})</b> · Regime: <code>{_esc(chart_data.get('regime'))}</code>{pos_note}"
        await update.message.reply_photo(photo=png, caption=caption, parse_mode=ParseMode.HTML)
        self.audit.record("COMMAND", uid, cid, raw, "CHART_SNAP", f"{chart_data.get('symbol')}:{chart_data.get('timeframe')}")

    async def cmd_risk(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/risk"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        state = await self.bus.get_status()
        risk_payload = await self.bus.get_risk()
        text, kb = build_risk_view(risk_payload, state)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "RISK_PANEL", "OK")

    async def cmd_pause(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/pause"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        state = await self.bus.pause_bot("Paused via Telegram /pause")
        await update.message.reply_text(
            "⏸️ <b>Trading PAUSED</b> (new entries halted; existing SL/TP guards remain active).",
            parse_mode=ParseMode.HTML,
        )
        self.audit.record("COMMAND", uid, cid, raw, "PAUSE", f"paused={state.get('paused')}")

    async def cmd_resume(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/resume"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        state = await self.bus.resume_bot()
        await update.message.reply_text(
            "▶️ <b>Trading RESUMED</b> — entry scanning active.",
            parse_mode=ParseMode.HTML,
        )
        self.audit.record("COMMAND", uid, cid, raw, "RESUME", f"paused={state.get('paused')}")

    async def cmd_approval(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/approval"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        cur = await self.bus.get_status()
        next_val = not bool(cur.get("approvalMode", False))
        args = [a.lower() for a in (context.args or [])]
        if args and args[0] in {"on", "true", "ask"}:
            next_val = True
        elif args and args[0] in {"off", "false", "auto"}:
            next_val = False
        await self.bus.set_approval_mode(next_val)
        label = "ASK_ME_FIRST (ON)" if next_val else "AUTO (OFF)"
        await update.message.reply_text(f"🛡️ <b>HITL Approval Mode:</b> <code>{label}</code>", parse_mode=ParseMode.HTML)
        self.audit.record("COMMAND", uid, cid, raw, "APPROVAL_MODE", label)

    async def cmd_live(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/live"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        args = context.args or []
        if not args:
            await update.message.reply_text(
                "🔐 <b>PIN Required:</b> Usage <code>/live &lt;PIN&gt;</code> to arm 2-step confirmation for Live Capital Mode.",
                parse_mode=ParseMode.HTML,
            )
            self.audit.record("COMMAND", uid, cid, "/live", "SWITCH_LIVE_PIN_MISSING", "DENIED")
            return
        if not self.security.verify_live_pin(args[0]):
            await update.message.reply_text("❌ <b>Invalid Live Mode PIN.</b>", parse_mode=ParseMode.HTML)
            self.audit.record("COMMAND", uid, cid, "/live ***", "SWITCH_LIVE_PIN_INVALID", "DENIED")
            return

        cfm = self.confirmations.create(
            action_type="SWITCH_LIVE",
            summary="Switch execution from SHADOW / PAPER to LIVE CAPITAL MODE",
            payload={"shadowMode": False},
            user_id=uid or 0,
            chat_id=cid or 0,
        )
        text, kb = build_confirmation_card(
            cfm.token,
            "Switch to LIVE CAPITAL MODE",
            cfm.summary,
            ttl_sec=self.config.confirm_timeout_sec,
        )
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, "/live ***", "SWITCH_LIVE_CONFIRM_PROMPT", cfm.token)

    async def cmd_kill(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/kill"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        cfm = self.confirmations.create(
            action_type="KILL_SWITCH",
            summary="Square off 100% of open positions, cancel entries, and engage Emergency Lock",
            payload={"reason": "Emergency Kill Switch via Telegram /kill"},
            user_id=uid or 0,
            chat_id=cid or 0,
        )
        text, kb = build_confirmation_card(
            cfm.token,
            "EMERGENCY KILL SWITCH",
            cfm.summary,
            ttl_sec=self.config.confirm_timeout_sec,
        )
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "KILL_CONFIRM_PROMPT", cfm.token)

    async def cmd_sl(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/sl"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        args = context.args or []
        if len(args) < 2:
            await update.message.reply_text("Usage: <code>/sl &lt;SYMBOL&gt; &lt;PRICE&gt;</code> (e.g. <code>/sl NIFTY50 24150</code>)", parse_mode=ParseMode.HTML)
            return
        sym = args[0].upper()
        try:
            px = float(args[1])
        except ValueError:
            await update.message.reply_text("❌ Invalid SL price.")
            return
        await self.bus.update_sl_tp(symbol=sym, stop_loss=px)
        await update.message.reply_text(f"🛑 Updated <b>{_esc(sym)}</b> Stop Loss to <code>{px:,.2f}</code>", parse_mode=ParseMode.HTML)
        self.audit.record("COMMAND", uid, cid, raw, "SET_SL", f"{sym}:{px}")

    async def cmd_tp(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/tp"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        args = context.args or []
        if len(args) < 2:
            await update.message.reply_text("Usage: <code>/tp &lt;SYMBOL&gt; &lt;PRICE&gt;</code> (e.g. <code>/tp CRUDEOIL 6420</code>)", parse_mode=ParseMode.HTML)
            return
        sym = args[0].upper()
        try:
            px = float(args[1])
        except ValueError:
            await update.message.reply_text("❌ Invalid TP price.")
            return
        await self.bus.update_sl_tp(symbol=sym, take_profit=px)
        await update.message.reply_text(f"🎯 Updated <b>{_esc(sym)}</b> Take Profit to <code>{px:,.2f}</code>", parse_mode=ParseMode.HTML)
        self.audit.record("COMMAND", uid, cid, raw, "SET_TP", f"{sym}:{px}")

        await update.message.reply_text("🎯 Updated SL/TP", parse_mode=ParseMode.HTML) if False else None

    async def cmd_scan(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/scan"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        args = context.args or []
        tf = args[0].lower() if len(args) >= 1 else "15m"
        mkt = args[1].upper() if len(args) >= 2 else "ALL"
        scan_data = await self.bus.scan_setups(tf, mkt)
        text, kb = build_scan_view(scan_data)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "SCAN_SETUPS", f"{tf}:{mkt}")

    async def cmd_orderflow(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/orderflow"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        sym = context.args[0].upper() if (context.args and len(context.args) >= 1) else None
        payload = await self.bus.get_orderflow(sym)
        text, kb = build_orderflow_view(payload)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "ORDERFLOW", str(payload.get("symbol")))

    async def cmd_india(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/india"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        payload = await self.bus.get_india_pulse()
        text, kb = build_india_view(payload)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "INDIA_PULSE", "OK")

    async def cmd_perf(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/perf"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        perf = await self.bus.get_performance()
        rejs = await self.bus.get_rejections()
        text, kb = build_perf_view(perf, rejs)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "PERFORMANCE", "OK")

    async def cmd_strategy(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/strategy"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        strats = await self.bus.get_strategies()
        state = await self.bus.get_status()
        text, kb = build_strategy_view(strats, state)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "STRATEGY", str(state.get("strategyId")))

    async def cmd_alert(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/alert"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        args = context.args or []
        if len(args) >= 2:
            sym = args[0].upper()
            try:
                target = float(args[-1])
            except ValueError:
                await update.message.reply_text("Usage: <code>/alert XAU/USD 2680</code>", parse_mode=ParseMode.HTML)
                return
            st = await self.bus.get_status()
            cur = (st.get("priceBySymbol") or {}).get(sym)
            self.alerts.add_alert(sym, target, current_price=float(cur) if cur else None)
            self.audit.record("COMMAND", uid, cid, raw, "ADD_ALERT", f"{sym}@{target}")
        text, kb = build_alerts_view(self.alerts.list_active())
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)

    async def cmd_predict(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/predict"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        syms = [a.upper() for a in (context.args or [])] or None
        preds = await self.bus.get_predictions(syms)
        text, kb = build_predictions_view(preds)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "PREDICT", "OK")

    async def cmd_learn(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/learn"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        ls = await self.bus.get_learning_status()
        text, kb = build_learning_view(ls)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "LEARN_STATUS", "OK")

    async def cmd_superbrain(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/superbrain"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        args = context.args or []
        sym = args[0].upper() if len(args) >= 1 else None
        tf = args[1].lower() if len(args) >= 2 else "1h"
        if cid is not None:
            await context.bot.send_chat_action(chat_id=cid, action=ChatAction.TYPING)
        res = await self.bus.get_superbrain(sym, tf)
        text, kb = build_superbrain_view(res)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "SUPERBRAIN", f"{sym}:{tf}")

    async def cmd_dex(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/dex"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        args = context.args or []
        if not args:
            await update.message.reply_text("Usage: <code>/dex &lt;SOLANA_MINT_ADDRESS&gt;</code>", parse_mode=ParseMode.HTML)
            return
        dex = await self.bus.analyze_dex(args[0])
        text, kb = build_dex_view(dex)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "DEX_ANALYZE", args[0][:14])

    async def cmd_buy_sell(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else ""
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        action = "SELL" if raw.lower().startswith("/sell") else "BUY"
        sym = context.args[0].upper() if (context.args and len(context.args) >= 1) else "XAU/USD"
        cfm = self.confirmations.create(
            action_type="MANUAL_ORDER",
            summary=f"Execute {action} order on {sym} (via Risk Engine)",
            payload={"symbol": sym, "action": action},
            user_id=uid or 0,
            chat_id=cid or 0,
        )
        text, kb = build_confirmation_card(cfm.token, f"Manual {action} Order", cfm.summary, self.config.confirm_timeout_sec)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, f"MANUAL_{action}_PROMPT", sym)

    async def cmd_hitl(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """Show pending Human-in-the-Loop trade approval cards."""
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/hitl"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        pending = await self.bus.list_hitl_pending()
        if not pending:
            await update.message.reply_text("🛡️ No pending HITL trade proposals right now.")
            return
        for prop in pending[:3]:
            text, kb = build_hitl_trade_card(prop)
            await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "HITL_LIST", f"count={len(pending)}")

    async def cmd_be(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """Move Stop Loss to Breakeven (2-step confirmation)."""
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/be"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        sym = context.args[0].upper() if (context.args and len(context.args) >= 1) else "PRIMARY"
        cfm = self.confirmations.create(
            action_type="MOVE_SL_BE",
            summary=f"Move Stop Loss to Breakeven on {sym}",
            payload={"symbol": sym},
            user_id=uid or 0,
            chat_id=cid or 0,
        )
        text, kb = build_confirmation_card(cfm.token, f"Breakeven SL ({sym})", cfm.summary, self.config.confirm_timeout_sec)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "BE_SL_PROMPT", sym)

    async def cmd_trail(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """Trail Stop Loss by a percentage (default 0.5%, 2-step confirmation)."""
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/trail"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        args = list(context.args or [])
        sym = args[0].upper() if args else "PRIMARY"
        pct = 0.5
        if len(args) >= 2:
            try:
                pct = max(0.1, min(10.0, float(args[1].replace("%", ""))))
            except ValueError:
                await update.message.reply_text("Usage: <code>/trail [SYMBOL] [PCT]</code> (e.g. <code>/trail XAU/USD 0.5</code>)", parse_mode=ParseMode.HTML)
                return
        cfm = self.confirmations.create(
            action_type="TRAIL_SL",
            summary=f"Trail Stop Loss by {pct:.2f}% on {sym}",
            payload={"symbol": sym, "trailPct": pct},
            user_id=uid or 0,
            chat_id=cid or 0,
        )
        text, kb = build_confirmation_card(cfm.token, f"Trail SL ({sym})", cfm.summary, self.config.confirm_timeout_sec)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "TRAIL_SL_PROMPT", f"{sym}:{pct}")

    async def cmd_close(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """Close a single position partially or fully (2-step confirmation)."""
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/close"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        args = list(context.args or [])
        if not args:
            await update.message.reply_text("Usage: <code>/close &lt;SYMBOL&gt; [50%|100%]</code> (e.g. <code>/close XAU/USD 50%</code>)", parse_mode=ParseMode.HTML)
            return
        sym = args[0].upper()
        ratio = 1.0
        if len(args) >= 2:
            tok = args[1].strip()
            try:
                ratio = float(tok.replace("%", "")) / 100.0 if tok.endswith("%") else float(tok)
                ratio = max(0.1, min(1.0, ratio))
            except ValueError:
                await update.message.reply_text("Invalid ratio. Use <code>50%</code>, <code>100%</code>, or <code>0.5</code>.", parse_mode=ParseMode.HTML)
                return
        pct_lbl = f"{int(round(ratio * 100))}%"
        cfm = self.confirmations.create(
            action_type="CLOSE_POSITION",
            summary=f"Close {pct_lbl} of {sym} position",
            payload={"symbol": sym, "ratio": ratio, "reason": f"Telegram /close {sym} {pct_lbl}"},
            user_id=uid or 0,
            chat_id=cid or 0,
        )
        text, kb = build_confirmation_card(cfm.token, f"Close {sym}", cfm.summary, self.config.confirm_timeout_sec)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "CLOSE_PROMPT", f"{sym}:{pct_lbl}")

    async def cmd_closeall(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """Close all open positions without locking the bot (2-step confirmation)."""
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/closeall"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        cfm = self.confirmations.create(
            action_type="CLOSE_ALL",
            summary="Close 100% of ALL open positions (bot stays unlocked)",
            payload={"reason": "Telegram /closeall"},
            user_id=uid or 0,
            chat_id=cid or 0,
        )
        text, kb = build_confirmation_card(cfm.token, "Close All Positions", cfm.summary, self.config.confirm_timeout_sec)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "CLOSE_ALL_PROMPT", "OK")

    async def cmd_toggle_symbol(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """Mute, unmute, or toggle trading on a single instrument."""
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/toggle"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        args = list(context.args or [])
        if not args:
            st = await self.bus.get_status()
            disabled = st.get("disabledInstruments") or []
            msg = (
                "Usage: <code>/toggle &lt;SYMBOL&gt;</code> (also <code>/mute</code>, <code>/unmute</code>)\n"
                f"Muted now: <code>{_esc(', '.join(disabled) if disabled else 'None')}</code>"
            )
            await update.message.reply_text(msg, parse_mode=ParseMode.HTML)
            return
        sym = args[0].upper()
        low_cmd = raw.lower()
        enabled: bool | None = False if low_cmd.startswith("/mute") else (True if low_cmd.startswith("/unmute") else None)
        st = await self.bus.toggle_instrument(sym, enabled)
        disabled = st.get("disabledInstruments") or []
        is_muted = sym in [str(x).upper() for x in disabled]
        badge = "🔇 MUTED" if is_muted else "🔊 ENABLED"
        await update.message.reply_text(
            f"{badge}: <b>{_esc(sym)}</b>\nMuted instruments: <code>{_esc(', '.join(disabled) if disabled else 'None')}</code>",
            parse_mode=ParseMode.HTML,
        )
        self.audit.record("COMMAND", uid, cid, raw, "TOGGLE_SYMBOL", f"{sym}:{badge}")

    async def cmd_ai_status(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """Display the active local/cloud AI Brain configuration."""
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/ai"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        cfg_path = self.config.data_dir / "ai_config.json"
        provider = model = base_url = "unknown"
        try:
            import json
            data = json.loads(cfg_path.read_text(encoding="utf-8"))
            provider = str(data.get("provider") or "auto")
            model = str(data.get("model") or "default")
            base_url = str(data.get("baseUrl") or "default")
        except Exception:
            pass
        await update.message.reply_text(
            self._build_ai_status_text(),
            parse_mode=ParseMode.HTML,
        )
        self.audit.record("COMMAND", uid, cid, raw, "AI_STATUS", "OK")

    def _build_ai_status_text(self) -> str:
        cfg_path = self.config.data_dir / "ai_config.json"
        provider = model = base_url = "unknown"
        try:
            import json
            data = json.loads(cfg_path.read_text(encoding="utf-8"))
            provider = str(data.get("provider") or "auto")
            model = str(data.get("model") or "default")
            base_url = str(data.get("baseUrl") or "default")
        except Exception:
            pass
        return (
            "🤖 <b>AI Brain Config</b>\n"
            "────────────────────────\n"
            f"• <b>Provider:</b> <code>{_esc(provider)}</code>\n"
            f"• <b>Model:</b> <code>{_esc(model)}</code>\n"
            f"• <b>Endpoint:</b> <code>{_esc(base_url)}</code>\n"
            "<i>Tip: Send any plain message to chat directly with this model.</i>"
        )

    async def cmd_history(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """Show the 10 most recent closed trades with PnL and exit reasons."""
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else "/history"
        if not self.security.check_or_drop("COMMAND", uid, cid, raw):
            return
        hist = await self.bus.get_history()
        st = await self.bus.get_status()
        text, kb = build_history_view(hist, st)
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("COMMAND", uid, cid, raw, "HISTORY_VIEW", "OK")

    async def handle_free_text(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        uid, cid = self._ids(update)
        raw = update.message.text if update.message else ""
        if not self.security.check_or_drop("NLP_TEXT", uid, cid, raw):
            return

        state = await self.bus.get_status()
        intent: BotControlIntent = classify_natural_language_intent(raw, state)

        if intent.show_dashboard:
            if cid is not None:
                await context.bot.send_chat_action(chat_id=cid, action=ChatAction.TYPING)
            https_url, lan_url = await self._mobile_urls(uid)
            if https_url:
                await register_webapp_menu_button(context.bot, cid, https_url)
            text, kb = build_dashboard_card(https_url, lan_url)
            await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
            self.audit.record("NLP_DASHBOARD", uid, cid, raw, "OPEN_DASHBOARD", "OK")
            return

        if intent.show_panel:
            brain = await self.bus.get_brain(state.get("symbol"), state.get("timeframe"))
            macro = await self.bus.get_macro_intel(False)
            https_url, lan_url = await self._mobile_urls(uid)
            text, kb = build_master_panel(
                state,
                brain=brain,
                macro=macro,
                webapp_url=https_url or lan_url,
                dry_run=self.bus.is_dry_run,
            )
            await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
            self.audit.record("NLP_PANEL", uid, cid, raw, "OPEN_PANEL", "OK")
            return

        if intent.quick_view:
            if intent.set_alert_price and intent.chart_symbol:
                cur = (state.get("priceBySymbol") or {}).get(intent.chart_symbol)
                self.alerts.add_alert(intent.chart_symbol, intent.set_alert_price, current_price=float(cur) if cur else None)
            if intent.quick_view == "SCAN":
                text, kb = build_scan_view(await self.bus.scan_setups(intent.chart_timeframe or "15m"))
            elif intent.quick_view == "ORDERFLOW":
                text, kb = build_orderflow_view(await self.bus.get_orderflow(intent.chart_symbol))
            elif intent.quick_view == "INDIA":
                text, kb = build_india_view(await self.bus.get_india_pulse())
            elif intent.quick_view == "PERF":
                text, kb = build_perf_view(await self.bus.get_performance(), await self.bus.get_rejections())
            elif intent.quick_view == "STRATEGY":
                text, kb = build_strategy_view(await self.bus.get_strategies(), state)
            elif intent.quick_view == "PREDICT":
                text, kb = build_predictions_view(await self.bus.get_predictions([intent.chart_symbol] if intent.chart_symbol else None))
            elif intent.quick_view == "SUPERBRAIN":
                text, kb = build_superbrain_view(await self.bus.get_superbrain(intent.chart_symbol, intent.chart_timeframe or "1h"))
            else:
                text, kb = build_alerts_view(self.alerts.list_active())
            await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
            self.audit.record("NLP_TOOL", uid, cid, raw, f"VIEW:{intent.quick_view}", "OK")
            return

        if intent.lane == "READ_ONLY":
            if cid is not None:
                await context.bot.send_chat_action(chat_id=cid, action=ChatAction.TYPING)
            chat_res = await self.bus.ask_brain_chat(raw, str(cid or "tg"))
            reply_text = str(chat_res.get("reply") or "Brain analysis unavailable.")
            # Condense & convert markdown bold to Telegram HTML cleanly
            html_reply = _esc(reply_text)
            html_reply = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", html_reply)
            html_reply = re.sub(r"(^|[\s(])_(.+?)_(?=[\s).,!?:;]|$)", r"\1<i>\2</i>", html_reply)
            for chunk in split_telegram_chunks(html_reply):
                await update.message.reply_text(chunk, parse_mode=ParseMode.HTML)
            if intent.wants_chart:
                chart_data = await self.bus.get_chart_data(intent.chart_symbol, intent.chart_timeframe)
                png = await render_chart_png(chart_data)
                await update.message.reply_photo(
                    photo=png,
                    caption=f"📈 <b>{_esc(chart_data.get('symbol'))} ({_esc(chart_data.get('timeframe'))})</b>",
                    parse_mode=ParseMode.HTML,
                )
            self.audit.record("NLP_READ", uid, cid, raw, "BRAIN_CHAT", "OK")
            return

        # CONTROL_ACTION: NEVER execute blindly — always require inline 2-step confirmation
        cfm = self.confirmations.create(
            action_type=intent.action_type,
            summary=intent.summary,
            payload=intent.params,
            user_id=uid or 0,
            chat_id=cid or 0,
        )
        text, kb = build_confirmation_card(
            cfm.token,
            f"NLP Parsed Action ({intent.action_type})",
            intent.summary,
            ttl_sec=self.config.confirm_timeout_sec,
        )
        await update.message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb)
        self.audit.record("NLP_ACTION", uid, cid, raw, f"CONFIRM_PROMPT:{intent.action_type}", cfm.token)

    async def handle_callback(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        query = update.callback_query
        if not query:
            return
        uid, cid = self._ids(update)
        data = str(query.data or "")
        if not self.security.check_or_drop("CALLBACK", uid, cid, data):
            await query.answer("Unauthorized.", show_alert=True)
            return

        # Always acknowledge immediately so Telegram buttons never get stuck loading
        await query.answer()

        if data in {"panel:refresh", "panel:pause", "panel:resume", "panel:toggle_approval", "panel:to_shadow"}:
            if data == "panel:pause":
                await self.bus.pause_bot("Paused from Master Panel")
            elif data == "panel:resume":
                await self.bus.resume_bot()
            elif data == "panel:toggle_approval":
                st = await self.bus.get_status()
                await self.bus.set_approval_mode(not bool(st.get("approvalMode", False)))
            elif data == "panel:to_shadow":
                await self.bus.set_shadow_mode(True)

            state = await self.bus.get_status()
            brain = await self.bus.get_brain(state.get("symbol"), state.get("timeframe"))
            macro = await self.bus.get_macro_intel(False)
            https_url, lan_url = await self._mobile_urls(uid)
            text, kb = build_master_panel(state, brain, macro, https_url or lan_url, self.bus.is_dry_run)
            await self._safe_edit(query, text, kb)
            self.audit.record("CALLBACK", uid, cid, data, data, "OK")
            return

        if data == "panel:positions":
            state = await self.bus.get_status()
            text, kb = build_positions_view(state)
            await self._safe_edit(query, text, kb)
            return

        if data in {"panel:brain", "brain:refresh"}:
            state = await self.bus.get_status()
            brain = await self.bus.get_brain(state.get("symbol"), state.get("timeframe"))
            macro = await self.bus.get_macro_intel(refresh=(data == "brain:refresh"))
            text, kb = build_brain_brief(state, brain, macro)
            await self._safe_edit(query, text, kb)
            return

        if data == "panel:risk":
            state = await self.bus.get_status()
            risk_payload = await self.bus.get_risk()
            text, kb = build_risk_view(risk_payload, state)
            await self._safe_edit(query, text, kb)
            return

        if data == "panel:chart":
            state = await self.bus.get_status()
            chart_data = await self.bus.get_chart_data(state.get("symbol"), state.get("timeframe"))
            png = await render_chart_png(chart_data)
            if cid is not None:
                await context.bot.send_photo(
                    chat_id=cid,
                    photo=png,
                    caption=f"📈 <b>{_esc(chart_data.get('symbol'))} ({_esc(chart_data.get('timeframe'))})</b> · Regime: <code>{_esc(chart_data.get('regime'))}</code>",
                    parse_mode=ParseMode.HTML,
                )
            self.audit.record("CALLBACK", uid, cid, data, "CHART_SNAP", "OK")
            return

        if data == "panel:req_live":
            await self._safe_edit(
                query,
                "🔐 <b>Live Capital Gate Locked</b>\nRun <code>/live &lt;PIN&gt;</code> in chat to switch from Shadow to Live mode safely.",
                build_master_panel(await self.bus.get_status(), webapp_url=self.config.webapp_url, dry_run=self.bus.is_dry_run)[1],
            )
            return

        if data == "panel:req_kill":
            cfm = self.confirmations.create(
                action_type="KILL_SWITCH",
                summary="Square off ALL positions and lock the trading engine immediately",
                payload={"reason": "Panel Emergency Kill Switch"},
                user_id=uid or 0,
                chat_id=cid or 0,
            )
            text, kb = build_confirmation_card(cfm.token, "EMERGENCY KILL SWITCH", cfm.summary, self.config.confirm_timeout_sec)
            await self._safe_edit(query, text, kb)
            return

        if data == "panel:hub":
            state = await self.bus.get_status()
            text, kb = build_tools_hub(state)
            await self._safe_edit(query, text, kb)
            return

        if data.startswith("hub:") or data.startswith("tool:"):
            await self._handle_hub_and_tool_callback(query, context, data, uid, cid)
            return

        if data.startswith("pause:dur:"):
            mins = int(data.split(":", 2)[2])
            if mins > 0:
                await self.bus.pause_for_minutes(mins, f"Timed pause {mins}m via Telegram")
            else:
                await self.bus.pause_bot("Indefinite pause via Telegram")
            state = await self.bus.get_status()
            text, kb = build_pause_menu(state)
            await self._safe_edit(query, text, kb)
            self.audit.record("CALLBACK", uid, cid, data, "PAUSE_DURATION", f"{mins}m")
            return

        if data.startswith("pos:"):
            await self._handle_position_callback(query, data, uid, cid)
            return

        if data.startswith("risk:"):
            await self._handle_risk_callback(query, data, uid, cid)
            return

        if data.startswith("cfm:"):
            await self._handle_confirmation_callback(query, data, uid, cid)
            return

        if data.startswith("hitl:"):
            _, decision, pid = data.split(":", 2)
            res = await self.bus.resolve_hitl(pid, decision)
            if res.get("expired"):
                await self._safe_edit(query, "⏱️ <b>Expired (Not Executed)</b>\nStale-signal guard prevented late fill.")
            else:
                badge = "✅ EXECUTED" if res.get("executed") else "❌ NOT EXECUTED"
                await self._safe_edit(query, f"🛡️ <b>HITL Decision ({decision}): {badge}</b>\n{_esc(res.get('reason'))}")
            self.audit.record("CALLBACK", uid, cid, data, f"HITL:{decision}", str(res.get("reason") or "OK"))

    async def _handle_position_callback(self, query: Any, data: str, uid: int | None, cid: int | None) -> None:
        parts = data.split(":", 2)
        op = parts[1]
        sym = parts[2] if len(parts) > 2 else "PRIMARY"

        if op == "be":
            await self.bus.move_sl_breakeven(sym)
        elif op == "trail":
            await self.bus.trail_sl(sym, 0.5)
        elif op == "close50":
            await self.bus.close_position(sym, 0.5, f"Book 50% {sym} via Telegram")
        elif op == "req_close100":
            cfm = self.confirmations.create(
                action_type="CLOSE_POSITION",
                summary=f"Exit 100% of {sym}",
                payload={"symbol": sym, "ratio": 1.0, "reason": f"Exit 100% {sym} via Telegram"},
                user_id=uid or 0,
                chat_id=cid or 0,
            )
            text, kb = build_confirmation_card(cfm.token, f"Exit 100% {sym}", cfm.summary, self.config.confirm_timeout_sec)
            await self._safe_edit(query, text, kb)
            return
        elif op == "req_close_all":
            cfm = self.confirmations.create(
                action_type="CLOSE_ALL",
                summary="Square off 100% of ALL open positions",
                payload={"reason": "Close All via Telegram Positions"},
                user_id=uid or 0,
                chat_id=cid or 0,
            )
            text, kb = build_confirmation_card(cfm.token, "Close All Positions", cfm.summary, self.config.confirm_timeout_sec)
            await self._safe_edit(query, text, kb)
            return

        state = await self.bus.get_status()
        text, kb = build_positions_view(state)
        await self._safe_edit(query, text, kb)
        self.audit.record("CALLBACK", uid, cid, data, f"POS_{op.upper()}", "OK")

    async def _handle_risk_callback(self, query: Any, data: str, uid: int | None, cid: int | None) -> None:
        _, op, val = data.split(":", 2)
        if op == "set_rpt":
            await self.bus.update_risk({"riskPerTradePercent": float(val)})
        elif op == "set_mdl":
            await self.bus.update_risk({"maxDailyLossPercent": float(val)})
        elif op == "set_mpos":
            await self.bus.update_risk({"maxOpenPositions": int(val)})
        elif op == "inst":
            await self.bus.toggle_instrument(val)

        state = await self.bus.get_status()
        risk_payload = await self.bus.get_risk()
        text, kb = build_risk_view(risk_payload, state)
        await self._safe_edit(query, text, kb)
        self.audit.record("CALLBACK", uid, cid, data, f"RISK_{op.upper()}", val)

    async def _handle_confirmation_callback(self, query: Any, data: str, uid: int | None, cid: int | None) -> None:
        _, choice, token = data.split(":", 2)
        if choice == "no":
            self.confirmations.cancel(token)
            await self._safe_edit(query, "❌ <b>Cancelled</b> — no state or order was changed.")
            self.audit.record("CALLBACK", uid, cid, data, "CONFIRM_CANCEL", "CANCELLED")
            return

        item, msg = self.confirmations.pop_valid(token, uid, cid)
        if item is None:
            await self._safe_edit(query, _esc(msg))
            self.audit.record("CALLBACK", uid, cid, data, "CONFIRM_REJECT", msg)
            return

        act = item.action_type
        p = item.payload
        outcome_msg = f"✅ Executed: {item.summary}"

        if act == "KILL_SWITCH":
            res = await self.bus.kill_switch(str(p.get("reason") or "Telegram Kill Switch"))
            outcome_msg = f"🚨 <b>KILL SWITCH EXECUTED</b> — Closed {res.get('closedCount', 0)} position(s), trading locked."
        elif act == "CLOSE_ALL":
            res = await self.bus.close_all_positions(str(p.get("reason") or "Close All"))
            outcome_msg = f"💣 <b>Closed All Positions</b> ({res.get('closedCount', 0)} closed)."
        elif act == "CLOSE_POSITION":
            res = await self.bus.close_position(str(p.get("symbol") or "PRIMARY"), float(p.get("ratio") or 1.0), str(p.get("reason") or "Telegram Close"))
            if not res.get("ok"):
                outcome_msg = f"⚠️ {_esc(res.get('error') or 'Close failed')}"
        elif act in {"SWITCH_LIVE", "SWITCH_SHADOW"}:
            await self.bus.set_shadow_mode(bool(p.get("shadowMode", False)))
        elif act == "PAUSE_DURATION":
            mins = int(p.get("minutes") or 0)
            if mins > 0:
                await self.bus.pause_for_minutes(mins, str(p.get("reason") or "NLP pause"))
            else:
                await self.bus.pause_bot(str(p.get("reason") or "NLP pause"))
        elif act == "RESUME":
            await self.bus.resume_bot()
        elif act == "SET_RISK_LIMIT":
            await self.bus.update_risk(p)
        elif act == "TOGGLE_APPROVAL":
            await self.bus.set_approval_mode(bool(p.get("enabled", True)))
        elif act == "MOVE_SL_BE":
            await self.bus.move_sl_breakeven(str(p.get("symbol") or "PRIMARY"))
        elif act == "TRAIL_SL":
            res = await self.bus.trail_sl(str(p.get("symbol") or "PRIMARY"), float(p.get("trailPct") or 0.5))
            outcome_msg = f"📐 <b>Trailing SL Updated</b> ({p.get('symbol')}, {float(p.get('trailPct') or 0.5):.2f}%)" if res.get("ok", True) else f"⚠️ {_esc(res.get('error') or 'Trail SL failed')}"
        elif act == "TOGGLE_INSTRUMENT":
            await self.bus.toggle_instrument(str(p.get("symbol") or ""), p.get("enabled"))
        elif act == "MANUAL_ORDER":
            sym = str(p.get("symbol") or "XAU/USD")
            side = str(p.get("action") or "BUY").upper()
            res = await self.bus.execute_manual_order(sym, side)
            outcome_msg = f"⚡ <b>Manual {side} {sym} Submitted</b>" if res.get("ok") or res.get("positions") is not None else f"⚠️ {_esc(res.get('error') or 'Rejected')}"

        await self._safe_edit(query, outcome_msg)
        self.audit.record("CONFIRM_EXEC", uid, cid, item.summary, act, outcome_msg)

    async def _handle_hub_and_tool_callback(
        self,
        query: Any,
        context: ContextTypes.DEFAULT_TYPE,
        data: str,
        uid: int | None,
        cid: int | None,
    ) -> None:
        if data == "hub:scan":
            text, kb = build_scan_view(await self.bus.scan_setups("15m", "ALL"))
            await self._safe_edit(query, text, kb)
        elif data == "hub:orderflow" or data.startswith("hub:of:"):
            sym = data.split(":", 2)[2] if data.startswith("hub:of:") else None
            text, kb = build_orderflow_view(await self.bus.get_orderflow(sym))
            await self._safe_edit(query, text, kb)
        elif data == "hub:india":
            text, kb = build_india_view(await self.bus.get_india_pulse())
            await self._safe_edit(query, text, kb)
        elif data == "hub:perf":
            text, kb = build_perf_view(await self.bus.get_performance(), await self.bus.get_rejections())
            await self._safe_edit(query, text, kb)
        elif data == "hub:strategy":
            st = await self.bus.get_status()
            text, kb = build_strategy_view(await self.bus.get_strategies(), st)
            await self._safe_edit(query, text, kb)
        elif data == "hub:alerts":
            text, kb = build_alerts_view(self.alerts.list_active())
            await self._safe_edit(query, text, kb)
        elif data == "hub:predict":
            text, kb = build_predictions_view(await self.bus.get_predictions())
            await self._safe_edit(query, text, kb)
        elif data == "hub:superbrain":
            st = await self.bus.get_status()
            text, kb = build_superbrain_view(await self.bus.get_superbrain(st.get("symbol"), "1h"))
            await self._safe_edit(query, text, kb)
        elif data == "hub:learn":
            text, kb = build_learning_view(await self.bus.get_learning_status())
            await self._safe_edit(query, text, kb)
        elif data == "hub:history":
            hist = await self.bus.get_history()
            st = await self.bus.get_status()
            text, kb = build_history_view(hist, st)
            await self._safe_edit(query, text, kb)
        elif data == "hub:ai":
            st = await self.bus.get_status()
            _, kb = build_tools_hub(st)
            await self._safe_edit(query, self._build_ai_status_text(), kb)
        elif data == "hub:pause_menu":
            st = await self.bus.get_status()
            text, kb = build_pause_menu(st)
            await self._safe_edit(query, text, kb)
        elif data == "hub:hitl":
            pending = await self.bus.list_hitl_pending()
            if not pending:
                await self._safe_edit(query, "🛡️ <b>No pending HITL trade proposals.</b>", build_tools_hub(await self.bus.get_status())[1])
            else:
                text, kb = build_hitl_trade_card(pending[0])
                await self._safe_edit(query, text, kb)
        elif data.startswith("tool:chart:"):
            sym = data.split(":", 2)[2]
            cdata = await self.bus.get_chart_data(sym, "15m")
            png = await render_chart_png(cdata)
            if cid is not None:
                await context.bot.send_photo(chat_id=cid, photo=png, caption=f"📈 <b>{_esc(sym)} (15m)</b>", parse_mode=ParseMode.HTML)
        elif data == "tool:eq_curve":
            hist = await self.bus.get_history()
            st = await self.bus.get_status()
            png = await render_equity_curve_png(list(hist.get("trades") or st.get("trades") or []), float(st.get("initialBalance") or 100000.0))
            if cid is not None:
                await context.bot.send_photo(chat_id=cid, photo=png, caption="📊 <b>Equity Curve</b>", parse_mode=ParseMode.HTML)
        elif data.startswith("tool:set_strat:"):
            sid = data.split(":", 2)[2]
            st = await self.bus.set_strategy(sid)
            text, kb = build_strategy_view(await self.bus.get_strategies(), st)
            await self._safe_edit(query, text, kb)
        elif data.startswith("tool:del_alert:"):
            aid = data.split(":", 2)[2]
            self.alerts.delete_alert(aid)
            text, kb = build_alerts_view(self.alerts.list_active())
            await self._safe_edit(query, text, kb)
        elif data == "tool:run_learn":
            res = await self.bus.run_learning_experiment()
            summary = (res.get("experiment") or {}).get("summary") or res.get("reason") or "Experiment complete"
            await self._safe_edit(query, f"🧬 <b>Self-Learning Experiment Complete</b>\n<i>{_esc(summary)}</i>", build_tools_hub(await self.bus.get_status())[1])
        elif data.startswith("tool:req_buy:") or data.startswith("tool:req_sell:"):
            _, op, sym = data.split(":", 2)
            side = "BUY" if op == "req_buy" else "SELL"
            cfm = self.confirmations.create(
                action_type="MANUAL_ORDER",
                summary=f"Execute {side} order on {sym}",
                payload={"symbol": sym, "action": side},
                user_id=uid or 0,
                chat_id=cid or 0,
            )
            text, kb = build_confirmation_card(cfm.token, f"Manual {side} {sym}", cfm.summary, self.config.confirm_timeout_sec)
            await self._safe_edit(query, text, kb)
        self.audit.record("CALLBACK", uid, cid, data, "HUB_TOOL", "OK")
