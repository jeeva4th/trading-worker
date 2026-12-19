"""Persistent Price Target Watchers & Alert Trigger Engine (`telegram_ctrl/alerts.py`)."""

from __future__ import annotations

import json
import time
import uuid
from pathlib import Path
from typing import Any


class PriceAlertManager:
    """Stores persistent symbol price alerts and evaluates real-time crossings."""

    def __init__(self, data_dir: str | Path):
        self.path = Path(data_dir) / "tg_price_alerts.json"
        self.path.parent.mkdir(parents=True, exist_ok=True)

    def _load(self) -> list[dict[str, Any]]:
        if not self.path.exists():
            return []
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            return raw if isinstance(raw, list) else []
        except Exception:
            return []

    def _save(self, items: list[dict[str, Any]]) -> None:
        self.path.write_text(json.dumps(items[-60:], indent=2), encoding="utf-8")

    def add_alert(
        self,
        symbol: str,
        target_price: float,
        current_price: float | None = None,
        condition: str | None = None,
    ) -> dict[str, Any]:
        items = self._load()
        sym = symbol.upper().strip()
        cond = (condition or "").upper()
        if cond not in {"ABOVE", "BELOW"}:
            if current_price and current_price > 0:
                cond = "ABOVE" if target_price >= current_price else "BELOW"
            else:
                cond = "ABOVE"
        alert = {
            "id": f"alt_{uuid.uuid4().hex[:8]}",
            "symbol": sym,
            "targetPrice": float(target_price),
            "condition": cond,
            "createdAtMs": int(time.time() * 1000),
            "triggered": False,
        }
        items.insert(0, alert)
        self._save(items)
        return alert

    def list_active(self) -> list[dict[str, Any]]:
        return [a for a in self._load() if not a.get("triggered")]

    def delete_alert(self, alert_id: str) -> bool:
        items = self._load()
        kept = [a for a in items if a.get("id") != alert_id]
        if len(kept) == len(items):
            return False
        self._save(kept)
        return True

    def clear_all(self) -> int:
        items = self._load()
        cnt = len([a for a in items if not a.get("triggered")])
        self._save([])
        return cnt

    def evaluate_prices(self, price_map: dict[str, float]) -> list[dict[str, Any]]:
        """Check active alerts against live price map and mark newly crossed alerts."""
        items = self._load()
        fired: list[dict[str, Any]] = []
        changed = False
        for alert in items:
            if alert.get("triggered"):
                continue
            sym = str(alert.get("symbol") or "")
            live = price_map.get(sym)
            if live is None or float(live) <= 0:
                continue
            target = float(alert.get("targetPrice") or 0)
            cond = alert.get("condition", "ABOVE")
            hit = (live >= target) if cond == "ABOVE" else (live <= target)
            if hit:
                alert["triggered"] = True
                alert["triggeredPrice"] = float(live)
                alert["triggeredAtMs"] = int(time.time() * 1000)
                fired.append(dict(alert))
                changed = True
        if changed:
            self._save(items)
        return fired
