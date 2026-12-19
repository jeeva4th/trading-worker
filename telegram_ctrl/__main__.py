"""Entrypoint for the Async Telegram Command & Control Center (`python -m telegram_ctrl`).

Usage:
  Live Bot Control Center (long polling):
    .venv\\Scripts\\python.exe -m telegram_ctrl

  Dry-Run Sandbox Mode (safe testing from your phone against MockDryRunControlBus):
    .venv\\Scripts\\python.exe -m telegram_ctrl --test-telegram

  Automated Non-Network Verification Harness:
    .venv\\Scripts\\python.exe -m telegram_ctrl --verify-harness
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import uuid
from pathlib import Path
from typing import Any

from telegram.ext import Application

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from telegram_ctrl.actions import TelegramControlRouter
from telegram_ctrl.alerts import PriceAlertManager
from telegram_ctrl.chart_renderer import render_chart_png, render_equity_curve_png
from telegram_ctrl.config import load_control_config
from telegram_ctrl.control_bus import LiveBotControlBus, MockDryRunControlBus
from telegram_ctrl.nlp_router import classify_natural_language_intent, split_telegram_chunks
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
    build_hitl_trade_card,
    build_master_panel,
    register_bot_commands,
    register_webapp_menu_button,
)


def _acquire_single_instance_lock(lock_path: Path) -> Any:
    """Prevent duplicate telegram_ctrl polling processes (which cause 409 Conflict)."""
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    fh = lock_path.open("a+b")
    try:
        if os.name == "nt":
            import msvcrt
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fh
    except OSError:
        fh.close()
        return None


async def _run_bot(dry_run: bool = False) -> None:
    config = load_control_config(PROJECT_ROOT, dry_run=dry_run)
    if not config.bot_token:
        raise RuntimeError(
            "TELEGRAM_BOT_TOKEN not found in .env or data/telegram_config.json."
        )

    lock_handle = _acquire_single_instance_lock(Path(config.data_dir) / ".tg_ctrl.lock")
    if lock_handle is None:
        print("telegram_ctrl already running; exiting duplicate instance cleanly.")
        return

    audit = AuditLogger(config.data_dir)
    security = OwnerSecurityMiddleware(config, audit)
    confirmations = PendingConfirmationStore(timeout_sec=config.confirm_timeout_sec)
    bus = (
        MockDryRunControlBus(hitl_timeout_sec=config.hitl_timeout_sec)
        if dry_run
        else LiveBotControlBus(base_url=config.bot_api_base_url)
    )

    tunnel = MobileTunnelManager(
        data_dir=config.data_dir,
        target_port=5555,
        configured_url=config.webapp_url,
    )
    app = Application.builder().token(config.bot_token).build()
    notifier = PriorityNotificationEngine(
        bot=app.bot,
        chat_id=config.allowed_chat_id,
        data_dir=config.data_dir,
    )
    router = TelegramControlRouter(
        config, bus, security, confirmations, audit, notifier, tunnel=tunnel
    )
    router.register_handlers(app)

    async def handle_outbound_event(ev: dict[str, Any]) -> None:
        kind = str(ev.get("kind") or "")
        prio = "CRITICAL" if ev.get("priority") == "CRITICAL" else "INFO"
        if kind == "HITL_PROPOSAL" and isinstance((ev.get("payload") or {}).get("proposal"), dict):
            prop = ev["payload"]["proposal"]
            text, kb = build_hitl_trade_card(prop)
            png = None
            try:
                cdata = await bus.get_chart_data(prop.get("symbol"), prop.get("timeframe"))
                png = await render_chart_png(cdata)
            except Exception:
                png = None
            await notifier.enqueue("CRITICAL", text, reply_markup=kb, photo_bytes=png, kind="HITL")
            return
        await notifier.enqueue(prio, str(ev.get("bodyHtml") or ev.get("title") or ""), kind=kind)

    await app.initialize()
    await register_bot_commands(app.bot)
    await app.start()

    https_base = "" if dry_run else await tunnel.ensure_started(wait_timeout_sec=18.0)
    secret = resolve_dashboard_secret(config.data_dir)
    startup_token = sign_mobile_dashboard_token(secret, config.owner_user_id, ttl_sec=21600)
    signed_https_url = tunnel.build_authenticated_url(https_base, startup_token) if https_base else ""
    signed_lan_url = tunnel.build_authenticated_url(tunnel.get_lan_url(), startup_token)
    if signed_https_url:
        await register_webapp_menu_button(app.bot, config.allowed_chat_id, signed_https_url)

    bg_task = asyncio.create_task(notifier.run_forever(on_external_event=handle_outbound_event))
    hb_path = Path(config.data_dir) / ".tg_ctrl.heartbeat"
    hb_stop = asyncio.Event()

    async def heartbeat_loop() -> None:
        while not hb_stop.is_set():
            try:
                hb_path.parent.mkdir(parents=True, exist_ok=True)
                hb_path.write_text(str(os.getpid()), encoding="utf-8")
            except Exception:
                pass
            await asyncio.sleep(5.0)

    hb_task = asyncio.create_task(heartbeat_loop())

    async def price_alert_watcher() -> None:
        while not hb_stop.is_set():
            try:
                active = router.alerts.list_active()
                if active:
                    st = await bus.get_status()
                    pmap = dict(st.get("priceBySymbol") or {})
                    # Also fetch missing alert symbol quotes cleanly from chart_data
                    for al in active:
                        asym = str(al.get("symbol") or "")
                        if asym and asym not in pmap:
                            try:
                                cdata = await bus.get_chart_data(asym, "15m")
                                c = cdata.get("candles") or []
                                if c:
                                    pmap[asym] = float(c[-1].get("close") or 0)
                            except Exception:
                                pass
                    for hit in router.alerts.evaluate_prices(pmap):
                        sym = str(hit.get("symbol"))
                        live = float(hit.get("triggeredPrice") or 0)
                        tgt = float(hit.get("targetPrice") or 0)
                        from telegram_ctrl.ui import _btn
                        from telegram import InlineKeyboardMarkup
                        kb = InlineKeyboardMarkup([[
                            _btn(f"📈 Chart {sym}", callback_data=f"tool:chart:{sym}"),
                            _btn(f"🔍 Scan {sym}", callback_data="hub:scan"),
                        ]])
                        await notifier.enqueue(
                            "CRITICAL",
                            f"🔔 <b>PRICE TARGET TRIGGERED</b>\n<b>{sym}</b> crossed <code>{tgt:,.2f}</code> ({hit.get('condition')})\nLive Price: <code>{live:,.2f}</code>",
                            reply_markup=kb,
                            kind="PRICE_ALERT",
                        )
            except Exception:
                pass
            await asyncio.sleep(12.0)

    alert_task = asyncio.create_task(price_alert_watcher())

    if config.allowed_chat_id is not None:
        mode_lbl = "DRY-RUN MOCK BROKER (Zero Capital at Risk)" if dry_run else "LIVE BOT CONTROLBUS"
        try:
            st = await bus.get_status()
            text, kb = build_master_panel(
                st,
                webapp_url=signed_https_url or signed_lan_url,
                dry_run=dry_run,
            )
            await notifier.enqueue(
                "CRITICAL",
                f"🚀 <b>Telegram Command Center Online</b> [{mode_lbl}]\n\n{text}",
                reply_markup=kb,
                kind="STARTUP",
            )
            if dry_run:
                pending = await bus.list_hitl_pending()
                if pending:
                    htext, hkb = build_hitl_trade_card(pending[0])
                    cdata = await bus.get_chart_data(pending[0]["symbol"], pending[0]["timeframe"])
                    hpng = await render_chart_png(cdata)
                    await notifier.enqueue("CRITICAL", htext, reply_markup=hkb, photo_bytes=hpng, kind="MOCK_HITL")
        except Exception:
            pass

    try:
        if config.webhook_mode and config.webhook_url:
            await app.updater.start_webhook(
                listen=config.webhook_listen,
                port=config.webhook_port,
                webhook_url=config.webhook_url,
                allowed_updates=["message", "callback_query"],
            )
        else:
            await app.updater.start_polling(
                allowed_updates=["message", "callback_query"],
                drop_pending_updates=False,
            )
        await asyncio.Event().wait()
    finally:
        hb_stop.set()
        hb_task.cancel()
        alert_task.cancel()
        try:
            hb_path.unlink(missing_ok=True)
        except Exception:
            pass
        notifier.stop()
        bg_task.cancel()
        await tunnel.stop()
        if hasattr(bus, "aclose"):
            await bus.aclose()
        await app.updater.stop()
        await app.stop()
        await app.shutdown()


async def run_verification_harness() -> dict[str, Any]:
    """Deterministic offline self-test of security, confirmations, NLP, HITL expiry & chart PNG."""
    tmp_dir = PROJECT_ROOT / "data" / f"_tg_verify_{uuid.uuid4().hex[:8]}"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    cfg = load_control_config(PROJECT_ROOT, dry_run=True)
    cfg.owner_user_id = 1363004222
    cfg.allowed_chat_id = 1363004222
    cfg.live_pin = "4242"
    cfg.data_dir = str(tmp_dir)

    audit = AuditLogger(tmp_dir)
    sec = OwnerSecurityMiddleware(cfg, audit)
    store = PendingConfirmationStore(timeout_sec=30)
    bus = MockDryRunControlBus(hitl_timeout_sec=90)

    assert sec.check_or_drop("COMMAND", 1363004222, 1363004222, "/panel") is True
    assert sec.check_or_drop("COMMAND", 999999, 1363004222, "/kill") is False
    assert sec.verify_live_pin("4242") is True
    assert sec.verify_live_pin("0000") is False

    # 30s expiration check
    c_exp = store.create("KILL_SWITCH", "Kill", {}, 1363004222, 1363004222, ttl_sec=0)
    await asyncio.sleep(0.02)
    popped, reason = store.pop_valid(c_exp.token, 1363004222, 1363004222)
    assert popped is None and "expired" in reason.lower()

    # NLP classification checks
    menu_intent = classify_natural_language_intent("What can we do now")
    assert menu_intent.lane == "READ_ONLY" and menu_intent.show_panel is True

    ro = classify_natural_language_intent("Inspect Bank Nifty 15m chart right now")
    assert ro.lane == "READ_ONLY" and ro.wants_chart and ro.chart_symbol == "BANKNIFTY"

    act_pause = classify_natural_language_intent("Pause new trades for the next 2 hours")
    assert act_pause.lane == "CONTROL_ACTION" and act_pause.action_type == "PAUSE_DURATION"
    assert act_pause.params["minutes"] == 120

    act_close = classify_natural_language_intent("Close half of my Crude position")
    assert act_close.lane == "CONTROL_ACTION" and act_close.action_type == "CLOSE_POSITION"
    assert act_close.params["symbol"] == "CRUDEOIL" and act_close.params["ratio"] == 0.5

    # HITL stale-signal timeout check
    stale = bus.inject_sample_hitl_proposal("XAU/USD", ttl_sec=0)
    await asyncio.sleep(0.02)
    res_stale = await bus.resolve_hitl(stale["proposalId"], "FULL")
    assert res_stale.get("expired") is True and res_stale.get("executed") is False

    # Pro features NLP + PriceAlertManager + Equity Curve checks
    scan_int = classify_natural_language_intent("scan setups on 15m")
    assert scan_int.quick_view == "SCAN"
    of_int = classify_natural_language_intent("show order flow on gold")
    assert of_int.quick_view == "ORDERFLOW" and of_int.chart_symbol == "XAU/USD"
    alt_int = classify_natural_language_intent("alert me when Gold hits 2685")
    assert alt_int.quick_view == "ALERTS" and alt_int.set_alert_price == 2685.0 and alt_int.chart_symbol == "XAU/USD"
    buy_int = classify_natural_language_intent("buy Gold")
    assert buy_int.lane == "CONTROL_ACTION" and buy_int.action_type == "MANUAL_ORDER"

    am = PriceAlertManager(tmp_dir)
    am.add_alert("XAU/USD", 2680.0, current_price=2650.0)
    assert len(am.evaluate_prices({"XAU/USD": 2660.0})) == 0
    assert len(am.evaluate_prices({"XAU/USD": 2685.0})) == 1

    eq_png = await render_equity_curve_png([{"pnl": 400}, {"pnl": -120}, {"pnl": 850}], 100000.0)
    assert eq_png.startswith(b"\x89PNG")

    # Mobile dashboard NLP check
    dash_intent = classify_natural_language_intent("open dashboard on mobile")
    assert dash_intent.lane == "READ_ONLY" and dash_intent.show_dashboard is True

    # Chart PNG rendering
    cdata = await bus.get_chart_data("XAU/USD", "15m")
    png = await render_chart_png(cdata)
    assert png.startswith(b"\x89PNG")

    # Chunking check
    assert len(split_telegram_chunks("x " * 3000)) >= 2

    lines = audit.log_path.read_text(encoding="utf-8").splitlines()
    import shutil
    shutil.rmtree(tmp_dir, ignore_errors=True)
    return {"ok": True, "auditEntries": len(lines), "chartBytes": len(png)}


def main() -> None:
    parser = argparse.ArgumentParser(description="AetherQuant Telegram Command & Control Center")
    parser.add_argument("--test-telegram", action="store_true", help="Run live Telegram bot against MockDryRunControlBus (zero capital)")
    parser.add_argument("--verify-harness", action="store_true", help="Run offline security/NLP/HITL/chart verification and exit")
    args = parser.parse_args()

    if args.verify_harness:
        if sys.platform == "win32":
            asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
        res = asyncio.run(run_verification_harness())
        print(json.dumps(res, indent=2))
        return

    asyncio.run(_run_bot(dry_run=args.test_telegram))


if __name__ == "__main__":
    main()
