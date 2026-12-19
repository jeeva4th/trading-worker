"""Configuration loader for Telegram Command & Control Center."""

from __future__ import annotations

import json
import os
from pathlib import Path
from pydantic import BaseModel, Field


def _load_dotenv_file(dotenv_path: Path) -> None:
    if not dotenv_path.exists():
        return
    try:
        for line in dotenv_path.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or "=" not in stripped:
                continue
            key, val = stripped.split("=", 1)
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = val
    except Exception:
        pass


class TelegramControlConfig(BaseModel):
    """Typed runtime configuration loaded from .env and data/telegram_config.json."""

    bot_token: str = ""
    owner_user_id: int | None = None
    allowed_chat_id: int | None = None
    live_pin: str = "2468"
    default_approval_mode: bool = False
    bot_api_base_url: str = "http://127.0.0.1:5555"
    webapp_url: str = ""
    webhook_mode: bool = False
    webhook_url: str = ""
    webhook_listen: str = "127.0.0.1"
    webhook_port: int = 8443
    confirm_timeout_sec: int = 30
    hitl_timeout_sec: int = 90
    data_dir: str = Field(default_factory=lambda: str(Path(__file__).resolve().parents[1] / "data"))
    dry_run: bool = False


def load_control_config(
    project_root: str | Path | None = None,
    dry_run: bool = False,
) -> TelegramControlConfig:
    """Resolve configuration from `.env`, environment variables, and `data/telegram_config.json`."""
    root = Path(project_root) if project_root else Path(__file__).resolve().parents[1]
    _load_dotenv_file(root / ".env")

    data_dir = Path(os.getenv("DATA_DIR") or (root / "data"))
    tg_json_path = data_dir / "telegram_config.json"

    json_cfg: dict = {}
    if tg_json_path.exists():
        try:
            json_cfg = json.loads(tg_json_path.read_text(encoding="utf-8")) or {}
        except Exception:
            json_cfg = {}

    token = (os.getenv("TELEGRAM_BOT_TOKEN") or str(json_cfg.get("botToken") or "")).strip()

    raw_chat = (os.getenv("TELEGRAM_ALLOWED_CHAT_ID") or str(json_cfg.get("chatId") or "")).strip()
    allowed_chat_id: int | None = None
    if raw_chat:
        try:
            allowed_chat_id = int(raw_chat)
        except ValueError:
            allowed_chat_id = None

    raw_owner = (os.getenv("TELEGRAM_OWNER_USER_ID") or "").strip()
    owner_user_id: int | None = None
    if raw_owner:
        try:
            owner_user_id = int(raw_owner)
        except ValueError:
            owner_user_id = None
    elif allowed_chat_id is not None and allowed_chat_id > 0:
        # Private DM chat ID equals Telegram user ID when explicit owner env var is omitted
        owner_user_id = allowed_chat_id

    live_pin = (os.getenv("TELEGRAM_LIVE_PIN") or "2468").strip()
    default_approval = (os.getenv("DEFAULT_APPROVAL_MODE") or "false").strip().lower() in {
        "1",
        "true",
        "yes",
    }
    base_url = (os.getenv("BOT_API_BASE_URL") or "http://127.0.0.1:5555").strip().rstrip("/")
    webapp_url = (os.getenv("TELEGRAM_WEBAPP_URL") or "").strip()
    webhook_mode = (os.getenv("TELEGRAM_WEBHOOK_MODE") or "false").strip().lower() in {
        "1",
        "true",
        "yes",
    }

    return TelegramControlConfig(
        bot_token=token,
        owner_user_id=owner_user_id,
        allowed_chat_id=allowed_chat_id,
        live_pin=live_pin,
        default_approval_mode=default_approval,
        bot_api_base_url=base_url,
        webapp_url=webapp_url,
        webhook_mode=webhook_mode,
        webhook_url=(os.getenv("TELEGRAM_WEBHOOK_URL") or "").strip(),
        webhook_port=int(os.getenv("TELEGRAM_WEBHOOK_PORT") or 8443),
        confirm_timeout_sec=int(os.getenv("CONFIRM_TIMEOUT_SEC") or 30),
        hitl_timeout_sec=int(os.getenv("HITL_APPROVAL_TIMEOUT_SEC") or 90),
        data_dir=str(data_dir),
        dry_run=dry_run,
    )
