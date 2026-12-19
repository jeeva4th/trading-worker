"""Priority Notification Engine & Anti-Spam Rate-Limited Async Queue."""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

PriorityTier = Literal["CRITICAL", "INFO"]


@dataclass
class QueuedNotification:
    priority: PriorityTier
    text: str
    parse_mode: str = "HTML"
    reply_markup: Any = None
    photo_bytes: bytes | None = None
    disable_notification: bool = False
    kind: str = "GENERIC"
    created_ts: float = field(default_factory=time.time)
    retries: int = 0


class PriorityNotificationEngine:
    """Async FIFO/priority queue with INFO batching, rate throttling, and outbound JSONL watcher."""

    def __init__(
        self,
        bot: Any,
        chat_id: int | None,
        data_dir: str | Path,
        min_interval_sec: float = 0.65,
        info_batch_window_sec: float = 20.0,
    ):
        self.bot = bot
        self.chat_id = chat_id
        self.data_dir = Path(data_dir)
        self.queue_path = self.data_dir / "tg_outbound_queue.jsonl"
        self.min_interval_sec = min_interval_sec
        self.info_batch_window_sec = info_batch_window_sec

        self._crit_queue: asyncio.Queue[QueuedNotification] = asyncio.Queue()
        self._info_buffer: list[str] = []
        self._last_info_flush_ts: float = time.time()
        self._last_send_ts: float = 0.0
        self._file_offset: int = self.queue_path.stat().st_size if self.queue_path.exists() else 0
        self._stop_event = asyncio.Event()
        self.sent_count = 0
        self.dropped_count = 0

    async def enqueue(
        self,
        priority: PriorityTier,
        text: str,
        reply_markup: Any = None,
        photo_bytes: bytes | None = None,
        kind: str = "GENERIC",
    ) -> None:
        if priority == "CRITICAL":
            await self._crit_queue.put(
                QueuedNotification(
                    priority="CRITICAL",
                    text=text,
                    reply_markup=reply_markup,
                    photo_bytes=photo_bytes,
                    disable_notification=False,
                    kind=kind,
                )
            )
        else:
            self._info_buffer.append(text.strip())

    def stop(self) -> None:
        self._stop_event.set()

    async def flush_due_info_batch(self, force: bool = False) -> int:
        now = time.time()
        if not self._info_buffer:
            return 0
        if not force and (now - self._last_info_flush_ts) < self.info_batch_window_sec:
            return 0

        items = self._info_buffer[:8]
        self._info_buffer = self._info_buffer[8:]
        self._last_info_flush_ts = now
        digest = "📋 <b>Bot Activity Digest (Silent)</b>\n\n" + "\n\n".join(items)
        await self._send_item(
            QueuedNotification(
                priority="INFO",
                text=digest[:3950],
                disable_notification=True,
                kind="INFO_DIGEST",
            )
        )
        return len(items)

    async def _send_item(self, item: QueuedNotification) -> bool:
        if not self.bot or self.chat_id is None:
            return False

        elapsed = time.time() - self._last_send_ts
        if elapsed < self.min_interval_sec:
            await asyncio.sleep(self.min_interval_sec - elapsed)

        for attempt in range(3):
            try:
                if item.photo_bytes is not None:
                    await self.bot.send_photo(
                        chat_id=self.chat_id,
                        photo=item.photo_bytes,
                        caption=item.text[:1020],
                        parse_mode=item.parse_mode,
                        reply_markup=item.reply_markup,
                        disable_notification=item.disable_notification,
                    )
                else:
                    await self.bot.send_message(
                        chat_id=self.chat_id,
                        text=item.text[:4050],
                        parse_mode=item.parse_mode,
                        reply_markup=item.reply_markup,
                        disable_notification=item.disable_notification,
                    )
                self._last_send_ts = time.time()
                self.sent_count += 1
                return True
            except Exception as exc:
                msg = str(exc).lower()
                retry_wait = 1.5 * (attempt + 1)
                if "retry after" in msg:
                    retry_wait = 3.0 * (attempt + 1)
                if attempt == 2:
                    self.dropped_count += 1
                    return False
                await asyncio.sleep(retry_wait)
        return False

    def poll_outbound_jsonl(self) -> list[dict[str, Any]]:
        """Non-blocking tail reader for Node engine alerts written to `tg_outbound_queue.jsonl`."""
        if not self.queue_path.exists():
            return []
        size = self.queue_path.stat().st_size
        if size <= self._file_offset:
            if size < self._file_offset:
                self._file_offset = 0
            else:
                return []

        events: list[dict[str, Any]] = []
        with self.queue_path.open("r", encoding="utf-8", errors="replace") as fh:
            fh.seek(self._file_offset)
            for line in fh:
                raw = line.strip()
                if not raw:
                    continue
                try:
                    events.append(json.loads(raw))
                except json.JSONDecodeError:
                    continue
            self._file_offset = fh.tell()
        return events

    async def run_forever(self, on_external_event: Any = None) -> None:
        """Background async dispatcher task (does not block bot execution)."""
        while not self._stop_event.is_set():
            try:
                for ev in self.poll_outbound_jsonl():
                    if on_external_event is not None:
                        await on_external_event(ev)
                    else:
                        prio = "CRITICAL" if ev.get("priority") == "CRITICAL" else "INFO"
                        await self.enqueue(prio, str(ev.get("bodyHtml") or ev.get("title") or ""), kind=str(ev.get("kind") or "EVENT"))

                while not self._crit_queue.empty():
                    crit = await self._crit_queue.get()
                    await self._send_item(crit)
                    self._crit_queue.task_done()

                await self.flush_due_info_batch(force=False)
            except Exception:
                pass
            await asyncio.sleep(1.0)
