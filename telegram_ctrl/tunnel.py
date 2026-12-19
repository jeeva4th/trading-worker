"""Async Cloudflare Quick Tunnel & LAN URL Manager for Telegram Mobile WebApp access."""

from __future__ import annotations

import asyncio
import os
import re
import shutil
import socket
from pathlib import Path
from urllib.parse import urlencode


TRYCLOUDFLARE_RE = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com", re.IGNORECASE)


def find_cloudflared_binary() -> str | None:
    which = shutil.which("cloudflared")
    if which:
        return which
    candidates = [
        Path(r"C:\Program Files (x86)\cloudflared\cloudflared.exe"),
        Path(r"C:\Program Files\cloudflared\cloudflared.exe"),
    ]
    for path in candidates:
        if path.exists():
            return str(path)
    return None


def detect_lan_ip() -> str | None:
    """Determine primary local LAN IPv4 address for same-Wi-Fi fallback."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        if ip and not ip.startswith("127."):
            return ip
    except OSError:
        return None
    finally:
        sock.close()
    return None


class MobileTunnelManager:
    """Manages public HTTPS tunnel (Cloudflare Quick Tunnel) + LAN fallback without blocking."""

    def __init__(
        self,
        data_dir: str | Path,
        target_port: int = 5555,
        configured_url: str = "",
    ):
        self.data_dir = Path(data_dir)
        self.target_port = target_port
        self.configured_url = (configured_url or os.getenv("TELEGRAM_WEBAPP_URL") or "").strip().rstrip("/")
        self.url_file = self.data_dir / ".tg_tunnel_url"
        self.https_url: str = self.configured_url
        self._proc: asyncio.subprocess.Process | None = None
        self._reader_task: asyncio.Task | None = None

    async def ensure_started(self, wait_timeout_sec: float = 12.0) -> str:
        """Start cloudflared Quick Tunnel asynchronously if no fixed HTTPS URL is configured."""
        if self.configured_url.startswith("https://"):
            self.https_url = self.configured_url
            return self.https_url

        if self._proc is not None and self._proc.returncode is None and self.https_url:
            return self.https_url

        binary = find_cloudflared_binary()
        if not binary:
            return ""

        self._proc = await asyncio.create_subprocess_exec(
            binary,
            "tunnel",
            "--no-autoupdate",
            "--url",
            f"http://127.0.0.1:{self.target_port}",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )

        found_event = asyncio.Event()

        async def _consume(stream: asyncio.StreamReader | None) -> None:
            if stream is None:
                return
            while True:
                line_bytes = await stream.readline()
                if not line_bytes:
                    break
                line = line_bytes.decode("utf-8", errors="replace")
                m = TRYCLOUDFLARE_RE.search(line)
                if m and not self.https_url:
                    self.https_url = m.group(0).rstrip("/")
                    try:
                        self.data_dir.mkdir(parents=True, exist_ok=True)
                        self.url_file.write_text(self.https_url, encoding="utf-8")
                    except OSError:
                        pass
                    found_event.set()

        async def _read_streams() -> None:
            await asyncio.gather(_consume(self._proc.stdout), _consume(self._proc.stderr))

        self._reader_task = asyncio.create_task(_read_streams())

        try:
            await asyncio.wait_for(found_event.wait(), timeout=wait_timeout_sec)
        except asyncio.TimeoutError:
            pass
        return self.https_url

    def get_lan_url(self) -> str:
        ip = detect_lan_ip()
        return f"http://{ip}:{self.target_port}" if ip else ""

    def build_authenticated_url(self, base_url: str, token: str) -> str:
        if not base_url:
            return ""
        sep = "&" if "?" in base_url else "?"
        return f"{base_url}{sep}{urlencode({'tg_auth': token})}"

    async def stop(self) -> None:
        if self._proc is not None and self._proc.returncode is None:
            self._proc.terminate()
            try:
                await asyncio.wait_for(self._proc.wait(), timeout=3.0)
            except asyncio.TimeoutError:
                self._proc.kill()
        if self._reader_task is not None and not self._reader_task.done():
            self._reader_task.cancel()
        try:
            self.url_file.unlink(missing_ok=True)
        except OSError:
            pass
