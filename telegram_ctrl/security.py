"""Security middleware, 2-step confirmation store, PIN gate, and IST audit logger."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from telegram_ctrl.config import TelegramControlConfig

IST = timezone(timedelta(hours=5, minutes=30))


def now_ist_iso() -> str:
    return datetime.now(IST).isoformat()


class AuditLogger:
    """Append-only persistent JSONL audit log storing every Telegram command & control outcome."""

    def __init__(self, data_dir: str | Path):
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.log_path = self.data_dir / "telegram_audit_log.jsonl"

    def record(
        self,
        event_type: str,
        user_id: int | None,
        chat_id: int | None,
        input_text: str,
        action: str,
        outcome: str,
        authorized: bool = True,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        entry = {
            "timestamp_ist": now_ist_iso(),
            "event_type": event_type,
            "user_id": user_id,
            "chat_id": chat_id,
            "authorized": authorized,
            "input": input_text[:400],
            "action": action,
            "outcome": outcome[:400],
            "metadata": metadata or {},
        }
        with self.log_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=True) + "\n")
        return entry


@dataclass
class PendingConfirmation:
    token: str
    action_type: str
    summary: str
    payload: dict[str, Any]
    user_id: int
    chat_id: int
    created_ts: float
    expires_ts: float


class PendingConfirmationStore:
    """Holds 2-step high-risk confirmation payloads with automatic 30s expiration."""

    def __init__(self, timeout_sec: int = 30):
        self.timeout_sec = max(5, timeout_sec)
        self._pending: dict[str, PendingConfirmation] = {}

    def prune(self) -> None:
        now = time.time()
        expired = [k for k, v in self._pending.items() if now > v.expires_ts]
        for k in expired:
            del self._pending[k]

    def create(
        self,
        action_type: str,
        summary: str,
        payload: dict[str, Any],
        user_id: int,
        chat_id: int,
        ttl_sec: int | None = None,
    ) -> PendingConfirmation:
        self.prune()
        now = time.time()
        ttl = float(ttl_sec if ttl_sec is not None else self.timeout_sec)
        token = f"cfm_{uuid.uuid4().hex[:10]}"
        item = PendingConfirmation(
            token=token,
            action_type=action_type,
            summary=summary,
            payload=payload,
            user_id=user_id,
            chat_id=chat_id,
            created_ts=now,
            expires_ts=now + ttl,
        )
        self._pending[token] = item
        return item

    def pop_valid(
        self,
        token: str,
        user_id: int | None,
        chat_id: int | None,
    ) -> tuple[PendingConfirmation | None, str]:
        now = time.time()
        item = self._pending.pop(token, None)
        if item is None:
            return None, "Confirmation not found or already used."
        if now > item.expires_ts:
            return None, "⏱️ Confirmation expired (30s safety timeout). Re-issue command if still intended."
        if user_id != item.user_id or chat_id != item.chat_id:
            return None, "Unauthorized confirmation owner mismatch."
        return item, "OK"

    def cancel(self, token: str) -> PendingConfirmation | None:
        return self._pending.pop(token, None)


class OwnerSecurityMiddleware:
    """Enforces strict Telegram Owner User ID + Allowed Chat ID checks on every interaction."""

    def __init__(self, config: TelegramControlConfig, audit_logger: AuditLogger):
        self.config = config
        self.audit = audit_logger

    def is_authorized(self, user_id: int | None, chat_id: int | None) -> bool:
        # Both TELEGRAM_OWNER_USER_ID and TELEGRAM_ALLOWED_CHAT_ID must match when configured.
        # Fail CLOSED if neither owner nor allowed chat ID is configured.
        if self.config.owner_user_id is None and self.config.allowed_chat_id is None:
            return False
        if self.config.owner_user_id is not None and user_id != self.config.owner_user_id:
            return False
        if self.config.allowed_chat_id is not None and chat_id != self.config.allowed_chat_id:
            return False
        return True

    def check_or_drop(
        self,
        event_type: str,
        user_id: int | None,
        chat_id: int | None,
        raw_input: str = "",
    ) -> bool:
        allowed = self.is_authorized(user_id, chat_id)
        if not allowed:
            self.audit.record(
                event_type=event_type,
                user_id=user_id,
                chat_id=chat_id,
                input_text=raw_input,
                action="SECURITY_GATE",
                outcome="UNAUTHORIZED_DROP",
                authorized=False,
            )
            return False
        return True

    def verify_live_pin(self, candidate_pin: str) -> bool:
        expected = (self.config.live_pin or "").strip()
        supplied = (candidate_pin or "").strip()
        if not expected or not supplied:
            return False
        return hmac.compare_digest(expected, supplied)


def resolve_dashboard_secret(data_dir: str | Path) -> str:
    """Resolve shared HMAC secret used to sign one-tap Telegram Mobile Dashboard links."""
    from_env = (os.getenv("DASHBOARD_ACCESS_SECRET") or "").strip()
    if from_env:
        return from_env
    sec_path = Path(data_dir) / ".tg_dashboard_secret"
    if sec_path.exists():
        val = sec_path.read_text(encoding="utf-8").strip()
        if len(val) >= 32:
            return val
    sec_path.parent.mkdir(parents=True, exist_ok=True)
    generated = secrets.token_hex(32)
    sec_path.write_text(generated, encoding="utf-8")
    return generated


def sign_mobile_dashboard_token(secret: str, user_id: int | None, ttl_sec: int = 21600) -> str:
    """Create `<exp>.<uid>.<hmac_sha256>` matching Node server `verifySignedMobileToken`."""
    exp = int(time.time()) + max(60, ttl_sec)
    uid = str(user_id if user_id is not None else 0)
    sig = hmac.new(
        secret.encode("utf-8"),
        f"{exp}.{uid}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return f"{exp}.{uid}.{sig}"
