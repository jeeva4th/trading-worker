"""Natural-Language Intent Classifier & Strict Control Payload Router (`telegram_ctrl/nlp_router.py`).

Classifies any plain-English Telegram message into two strict lanes:
  1. `READ_ONLY`: Intelligence queries routed straight to AI Brain / Macro Agents / Chart Renderer.
  2. `CONTROL_ACTION`: Trading/risk/mode mutations parsed into a strict Pydantic `BotControlIntent`,
     requiring explicit 2-step confirmation (`[Confirm Action]` / `[Cancel]`) before execution.
"""

from __future__ import annotations

import json
import re
from typing import Any, Literal

from pydantic import BaseModel, Field

from telegram_ctrl.security import AuditLogger

IntentLane = Literal["READ_ONLY", "CONTROL_ACTION"]
ControlActionType = Literal[
    "NONE",
    "PAUSE_DURATION",
    "RESUME",
    "CLOSE_POSITION",
    "CLOSE_ALL",
    "SET_RISK_LIMIT",
    "SWITCH_SHADOW",
    "TOGGLE_APPROVAL",
    "MOVE_SL_BE",
    "TOGGLE_INSTRUMENT",
    "KILL_SWITCH",
    "MANUAL_ORDER",
]


class BotControlIntent(BaseModel):
    """Strict typed intent emitted before any natural-language control action can be confirmed."""

    lane: IntentLane
    action_type: ControlActionType = "NONE"
    summary: str
    params: dict[str, Any] = Field(default_factory=dict)
    show_panel: bool = False
    show_dashboard: bool = False
    quick_view: str | None = None
    set_alert_price: float | None = None
    wants_chart: bool = False
    chart_symbol: str | None = None
    chart_timeframe: str | None = None
    confidence: float = Field(ge=0.0, le=1.0, default=0.9)


SYMBOL_ALIASES: list[tuple[str, str]] = [
    (r"\b(xau/?usd|gold|bullion)\b", "XAU/USD"),
    (r"\b(btc/?usdt|bitcoin|btc)\b", "BTC/USDT"),
    (r"\b(eth/?usdt|ethereum|eth)\b", "ETH/USDT"),
    (r"\b(sol/?usdt|solana|sol)\b", "SOL/USDT"),
    (r"\b(bank\s*nifty|banknifty)\b", "BANKNIFTY"),
    (r"\b(nifty\s*50|nifty50|nifty)\b", "NIFTY50"),
    (r"\b(sensex)\b", "SENSEX"),
    (r"\b(crude\s*oil|crudeoil|crude|mcx\s*crude)\b", "CRUDEOIL"),
]


def extract_symbol(text: str) -> str | None:
    low = (text or "").lower()
    for pat, sym in SYMBOL_ALIASES:
        if re.search(pat, low):
            return sym
    return None


def extract_timeframe(text: str) -> str | None:
    m = re.search(r"\b(1m|3m|5m|15m|30m|1h|4h|1d)\b", (text or "").lower())
    return m.group(1) if m else None


def classify_natural_language_intent(text: str, state: dict[str, Any] | None = None) -> BotControlIntent:
    """Parse free-text English into either `READ_ONLY` query or typed `CONTROL_ACTION` confirmation."""
    raw = (text or "").strip()
    low = raw.lower()
    sym = extract_symbol(raw)
    tf = extract_timeframe(raw)

    # 0. Mobile web dashboard entry shortcuts ("open dashboard", "enter dashboard", etc.)
    if re.search(
        r"\b(enter dashboard|open dashboard|mobile dashboard|show dashboard|launch dashboard|open web\s*app|open terminal|open ui|dashboard link)\b",
        low,
    ):
        return BotControlIntent(
            lane="READ_ONLY",
            action_type="NONE",
            summary="Open signed Mobile Web Dashboard",
            show_dashboard=True,
            confidence=0.98,
        )

    # 1. Interactive panel / menu phrases ("what can we do now", "show menu", etc.)
    # Greetings & "what can you do" go straight to the AI Brain chat so the model replies naturally.
    if re.search(
        r"\b(what can (?:we|i) do|open panel|show panel|control panel|main menu|show menu|commands|what options)\b",
        low,
    ) or low in {"help", "menu", "panel"}:
        return BotControlIntent(
            lane="READ_ONLY",
            action_type="NONE",
            summary="Open interactive Master Control Panel",
            show_panel=True,
            confidence=0.98,
        )

    # Question phrases strongly favor READ_ONLY unless clearly imperative control
    is_question = low.endswith("?") or bool(
        re.match(r"^(why|what|how|when|where|who|summarize|explain|inspect|show|check|tell me|give me)\b", low)
    )

    # 1. Kill switch / emergency stop
    if re.search(r"\b(kill switch|emergency stop|flatten everything|halt everything|emergency shutdown)\b", low):
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="KILL_SWITCH",
            summary="Trigger Emergency Kill Switch (close all positions + lock bot)",
            params={"reason": f"NLP request: {raw[:80]}"},
            confidence=0.96,
        )

    # 2. Close all positions
    if re.search(r"\b(close all|exit all|square off all|flatten all)\b", low):
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="CLOSE_ALL",
            summary="Close 100% of all open positions",
            params={"reason": f"NLP request: {raw[:80]}"},
            confidence=0.95,
        )

    # 3. Close partial / full single position
    m_close = re.search(r"\b(close|exit|book|cut|sell half|trim)\b", low)
    if m_close and not is_question and (sym or re.search(r"\b(position|trade|half|50%|100%)\b", low)):
        ratio = 0.5 if re.search(r"\b(half|50%|partial)\b", low) else 1.0
        target_sym = sym or "PRIMARY"
        pct_lbl = "50%" if ratio < 0.99 else "100%"
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="CLOSE_POSITION",
            summary=f"Close {pct_lbl} of {target_sym} position",
            params={"symbol": target_sym, "ratio": ratio, "reason": f"NLP: {raw[:80]}"},
            confidence=0.92,
        )

    # 4. Pause / timed pause / resume
    m_pause_dur = re.search(r"\bpause\b.*?\b(\d+(?:\.\d+)?)\s*(hour|hours|hr|hrs|min|mins|minute|minutes|m|h)\b", low)
    if m_pause_dur and not is_question:
        val = float(m_pause_dur.group(1))
        unit = m_pause_dur.group(2)
        minutes = int(round(val * 60)) if unit.startswith("h") else int(round(val))
        minutes = max(1, min(1440, minutes))
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="PAUSE_DURATION",
            summary=f"Pause new entries for {minutes} minutes (SL/TP stays active)",
            params={"minutes": minutes, "reason": f"NLP: {raw[:80]}"},
            confidence=0.94,
        )

    if re.search(r"^\s*(?:please\s+)?pause\b|\bpause new trades\b|\bstop taking trades\b", low) and not is_question:
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="PAUSE_DURATION",
            summary="Pause new trade entries (SL/TP protection stays active)",
            params={"minutes": 0, "reason": f"NLP: {raw[:80]}"},
            confidence=0.90,
        )

    if re.search(r"\b(resume trading|resume entries|unpause|start trading again)\b", low) and not is_question:
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="RESUME",
            summary="Resume automated trade entries",
            params={},
            confidence=0.92,
        )

    # 5. Daily loss limit / risk cap adjustment
    m_loss_amt = re.search(
        r"(?:daily\s*(?:max\s*)?loss(?:\s*limit)?|max\s*loss).*?\b(\d+(?:\.\d+)?)\s*(%|percent|pct|rupees|inr|rs|\$)?\b",
        low,
    )
    if m_loss_amt and not is_question:
        val = float(m_loss_amt.group(1))
        unit = (m_loss_amt.group(2) or "").lower()
        equity = float((state or {}).get("equity") or 100000.0) or 100000.0
        if "%" in unit or "percent" in unit or "pct" in unit or val <= 15.0:
            pct = round(max(0.25, min(15.0, val)), 2)
            summary = f"Set Daily Max Loss limit to {pct}%"
        elif "rupee" in unit or "inr" in unit or "rs" in unit or val >= 100.0:
            # Convert INR (~84 INR/USD) against USD equity or cap cleanly between 0.25%..10%
            usd_equiv = val / 84.0 if ("rupee" in unit or "inr" in unit or "rs" in unit) else val
            pct = round(max(0.25, min(10.0, (usd_equiv / max(100.0, equity)) * 100.0)), 2)
            summary = f"Lower Daily Max Loss limit to ~₹{val:,.0f} ({pct}% of equity)"
        else:
            pct = round(val, 2)
            summary = f"Set Daily Max Loss limit to {pct}%"
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="SET_RISK_LIMIT",
            summary=summary,
            params={"maxDailyLossPercent": pct},
            confidence=0.89,
        )

    # 6. Switch Shadow / Approval mode
    if re.search(r"\b(switch to|enable|turn on|go to)\s+(shadow|paper)\b", low) and not is_question:
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="SWITCH_SHADOW",
            summary="Switch execution mode to SHADOW / PAPER guard",
            params={"shadowMode": True},
            confidence=0.95,
        )

    if re.search(r"\b(turn on|enable|switch on)\s+(approval|ask me first|hitl)\b", low) and not is_question:
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="TOGGLE_APPROVAL",
            summary="Enable HITL Trade Approval Mode (ASK_ME_FIRST)",
            params={"enabled": True},
            confidence=0.93,
        )

    if re.search(r"\b(turn off|disable|switch off)\s+(approval|hitl)\b", low) and not is_question:
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="TOGGLE_APPROVAL",
            summary="Disable HITL Approval Mode (AUTO execution)",
            params={"enabled": False},
            confidence=0.93,
        )

    # 7. Move SL to Breakeven
    if re.search(r"\b(move|put|set)\b.*\b(sl|stop\s*loss)\b.*\b(breakeven|break\s*even|entry)\b", low) and not is_question:
        target_sym = sym or "PRIMARY"
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="MOVE_SL_BE",
            summary=f"Move Stop Loss to Breakeven on {target_sym}",
            params={"symbol": target_sym},
            confidence=0.91,
        )

    # 8. Instrument pause toggle
    if re.search(r"\b(pause|disable|mute)\b", low) and sym and not is_question:
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="TOGGLE_INSTRUMENT",
            summary=f"Pause new entries on {sym} only",
            params={"symbol": sym, "enabled": False},
            confidence=0.88,
        )

    # 9. Natural-language Alert creation ("alert me if gold hits 2680")
    m_alert = re.search(r"\b(?:alert|notify|ping|watch)\b.*?\b(?:at|hits|reaches|above|below|crosses|@)\s*\$?₹?(\d+(?:\.\d+)?)\b", low)
    if m_alert and sym:
        px = float(m_alert.group(1))
        return BotControlIntent(
            lane="READ_ONLY",
            action_type="NONE",
            summary=f"Set price alert on {sym} at {px}",
            quick_view="ALERTS",
            set_alert_price=px,
            chart_symbol=sym,
            confidence=0.93,
        )

    # 10. Manual BUY / SELL request ("buy gold", "sell btc") -> STRICT 2FA CONFIRMATION
    m_manual = re.match(r"^\s*(?:please\s+)?(buy|long|sell|short)\b", low)
    if m_manual and sym and not is_question:
        act = "BUY" if m_manual.group(1) in {"buy", "long"} else "SELL"
        return BotControlIntent(
            lane="CONTROL_ACTION",
            action_type="MANUAL_ORDER",
            summary=f"Execute {act} order on {sym}",
            params={"symbol": sym, "action": act},
            confidence=0.90,
        )

    # 11. Quick view shortcuts (scanner, orderflow, india, performance, strategy, predictions)
    if re.search(r"\b(scan setups|find setups|best setups|trade setups|opportunities|scanner)\b", low):
        return BotControlIntent(lane="READ_ONLY", summary="Setup Scanner", quick_view="SCAN", chart_timeframe=tf)
    if re.search(r"\b(order\s*flow|cvd|delta|footprint|imbalance|liquidity heatmap)\b", low):
        return BotControlIntent(lane="READ_ONLY", summary="Order Flow", quick_view="ORDERFLOW", chart_symbol=sym)
    if re.search(r"\b(india pulse|fii|dii|india market|nifty pulse|pcr|max pain|india vix)\b", low) and "news" not in low:
        return BotControlIntent(lane="READ_ONLY", summary="India Markets Pulse", quick_view="INDIA")
    if re.search(r"\b(performance|win rate|sharpe|sortino|equity curve|drawdown|profit factor|analytics)\b", low):
        return BotControlIntent(lane="READ_ONLY", summary="Performance Analytics", quick_view="PERF")
    if re.search(r"\b(strategies|switch strategy|strategy list|show alerts|my alerts)\b", low):
        qv = "ALERTS" if "alert" in low else "STRATEGY"
        return BotControlIntent(lane="READ_ONLY", summary=qv, quick_view=qv)
    if re.search(r"\b(predictions|forecast|predict)\b", low) and sym:
        return BotControlIntent(lane="READ_ONLY", summary="Predictions", quick_view="PREDICT", chart_symbol=sym)
    if re.search(r"\b(super\s*brain|ensemble|qlib|openbb|5\s*repo)\b", low):
        return BotControlIntent(lane="READ_ONLY", summary="SuperBrain Ensemble", quick_view="SUPERBRAIN", chart_symbol=sym, chart_timeframe=tf)

    # Default: READ_ONLY intelligence / chart / Brain query
    wants_chart = bool(re.search(r"\b(chart|inspect|candle|snapshot|plot|graph)\b", low))
    return BotControlIntent(
        lane="READ_ONLY",
        action_type="NONE",
        summary="Read-only AI Brain & Macro Intelligence query",
        params={"query": raw},
        wants_chart=wants_chart,
        chart_symbol=sym,
        chart_timeframe=tf,
        confidence=0.95,
    )


def split_telegram_chunks(text: str, max_len: int = 3950) -> list[str]:
    """Chunk long Brain responses cleanly within Telegram's 4096-character limit."""
    s = (text or "").strip()
    if not s:
        return []
    if len(s) <= max_len:
        return [s]
    chunks: list[str] = []
    while len(s) > max_len:
        idx = s.rfind("\n\n", 0, max_len)
        if idx < int(max_len * 0.4):
            idx = s.rfind("\n", 0, max_len)
        if idx < int(max_len * 0.4):
            idx = max_len
        chunks.append(s[:idx].strip())
        s = s[idx:].strip()
    if s:
        chunks.append(s)
    return chunks
