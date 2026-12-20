"""Async ControlBus bridging Telegram commands cleanly to live Node bot or Dry-Run mock broker."""

from __future__ import annotations

import math
import time
import uuid
from abc import ABC, abstractmethod
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx


class ControlBusProtocol(ABC):
    """Non-blocking interface decoupling Telegram UI/handlers from trading execution."""

    @property
    @abstractmethod
    def is_dry_run(self) -> bool: ...

    @abstractmethod
    async def get_status(self) -> dict[str, Any]: ...

    @abstractmethod
    async def get_brain(self, symbol: str | None = None, timeframe: str | None = None) -> dict[str, Any]: ...

    @abstractmethod
    async def get_macro_intel(self, refresh: bool = False) -> dict[str, Any]: ...

    @abstractmethod
    async def get_chart_data(self, symbol: str | None = None, timeframe: str | None = None) -> dict[str, Any]: ...

    @abstractmethod
    async def get_risk(self) -> dict[str, Any]: ...

    @abstractmethod
    async def update_risk(self, updates: dict[str, Any]) -> dict[str, Any]: ...

    @abstractmethod
    async def pause_bot(self, reason: str = "Paused via Telegram") -> dict[str, Any]: ...

    @abstractmethod
    async def pause_for_minutes(self, minutes: int, reason: str = "Timed pause via Telegram") -> dict[str, Any]: ...

    @abstractmethod
    async def resume_bot(self) -> dict[str, Any]: ...

    @abstractmethod
    async def close_position(self, symbol: str, ratio: float = 1.0, reason: str = "Telegram close") -> dict[str, Any]: ...

    @abstractmethod
    async def close_all_positions(self, reason: str = "Telegram close all") -> dict[str, Any]: ...

    @abstractmethod
    async def kill_switch(self, reason: str = "Telegram Kill Switch") -> dict[str, Any]: ...

    @abstractmethod
    async def update_sl_tp(self, symbol: str | None = None, stop_loss: float | None = None, take_profit: float | None = None) -> dict[str, Any]: ...

    @abstractmethod
    async def move_sl_breakeven(self, symbol: str) -> dict[str, Any]: ...

    @abstractmethod
    async def trail_sl(self, symbol: str, trail_pct: float = 0.5) -> dict[str, Any]: ...

    @abstractmethod
    async def set_approval_mode(self, enabled: bool) -> dict[str, Any]: ...

    @abstractmethod
    async def set_shadow_mode(self, enabled: bool) -> dict[str, Any]: ...

    @abstractmethod
    async def toggle_instrument(self, symbol: str, enabled: bool | None = None) -> dict[str, Any]: ...

    @abstractmethod
    async def ask_brain_chat(self, message: str, chat_id: str) -> dict[str, Any]: ...

    @abstractmethod
    async def list_hitl_pending(self) -> list[dict[str, Any]]: ...

    @abstractmethod
    async def resolve_hitl(self, proposal_id: str, decision: str) -> dict[str, Any]: ...

    @abstractmethod
    async def scan_setups(self, timeframe: str = "15m", market: str = "ALL") -> dict[str, Any]: ...

    @abstractmethod
    async def get_orderflow(self, symbol: str | None = None) -> dict[str, Any]: ...

    @abstractmethod
    async def get_india_pulse(self) -> dict[str, Any]: ...

    @abstractmethod
    async def get_performance(self) -> dict[str, Any]: ...

    @abstractmethod
    async def get_history(self) -> dict[str, Any]: ...

    @abstractmethod
    async def get_rejections(self) -> dict[str, Any]: ...

    @abstractmethod
    async def get_strategies(self) -> dict[str, Any]: ...

    @abstractmethod
    async def set_strategy(self, strategy_id: str) -> dict[str, Any]: ...

    @abstractmethod
    async def get_predictions(self, symbols: list[str] | None = None) -> dict[str, Any]: ...

    @abstractmethod
    async def get_learning_status(self) -> dict[str, Any]: ...

    @abstractmethod
    async def run_learning_experiment(self, symbol: str | None = None) -> dict[str, Any]: ...

    @abstractmethod
    async def analyze_dex(self, mint: str) -> dict[str, Any]: ...

    @abstractmethod
    async def execute_manual_order(self, symbol: str, action: str) -> dict[str, Any]: ...

    @abstractmethod
    async def get_superbrain(self, symbol: str | None = None, timeframe: str = "1h") -> dict[str, Any]: ...


class LiveBotControlBus(ControlBusProtocol):
    """Async HTTP ControlBus talking to AetherQuant server (`127.0.0.1:5555`) with strict non-blocking timeouts."""

    def __init__(self, base_url: str = "http://127.0.0.1:5555", timeout_sec: float = 8.0):
        self.base_url = base_url.rstrip("/")
        self.timeout_sec = timeout_sec
        self._client = httpx.AsyncClient(base_url=self.base_url, timeout=timeout_sec)

    @property
    def is_dry_run(self) -> bool:
        return False

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _get(self, path: str, params: dict[str, Any] | None = None, timeout: float | None = None) -> dict[str, Any]:
        resp = await self._client.get(path, params=params, timeout=timeout or self.timeout_sec)
        return resp.json()

    async def _post(self, path: str, body: dict[str, Any] | None = None, timeout: float | None = None) -> dict[str, Any]:
        resp = await self._client.post(path, json=body or {}, timeout=timeout or self.timeout_sec)
        return resp.json()

    async def get_status(self) -> dict[str, Any]:
        return await self._get("/api/worker/status")

    async def get_brain(self, symbol: str | None = None, timeframe: str | None = None) -> dict[str, Any]:
        params = {}
        if symbol:
            params["symbol"] = symbol
        if timeframe:
            params["timeframe"] = timeframe
        return await self._get("/api/worker/brain", params=params, timeout=12.0)

    async def get_macro_intel(self, refresh: bool = False) -> dict[str, Any]:
        return await self._get("/api/news/macro-intel", params={"refresh": "true" if refresh else "false"}, timeout=20.0)

    async def get_chart_data(self, symbol: str | None = None, timeframe: str | None = None) -> dict[str, Any]:
        params = {}
        if symbol:
            params["symbol"] = symbol
        if timeframe:
            params["timeframe"] = timeframe
        return await self._get("/api/worker/chart-data", params=params, timeout=10.0)

    async def get_risk(self) -> dict[str, Any]:
        return await self._get("/api/worker/risk")

    async def update_risk(self, updates: dict[str, Any]) -> dict[str, Any]:
        return await self._post("/api/worker/risk", updates)

    async def pause_bot(self, reason: str = "Paused via Telegram") -> dict[str, Any]:
        return await self._post("/api/worker/pause", {"reason": reason})

    async def pause_for_minutes(self, minutes: int, reason: str = "Timed pause via Telegram") -> dict[str, Any]:
        return await self._post("/api/worker/pause-for", {"minutes": minutes, "reason": reason})

    async def resume_bot(self) -> dict[str, Any]:
        return await self._post("/api/worker/resume")

    async def close_position(self, symbol: str, ratio: float = 1.0, reason: str = "Telegram close") -> dict[str, Any]:
        return await self._post("/api/worker/position/close", {"symbol": symbol, "ratio": ratio, "reason": reason})

    async def close_all_positions(self, reason: str = "Telegram close all") -> dict[str, Any]:
        return await self._post("/api/worker/close-all", {"reason": reason})

    async def kill_switch(self, reason: str = "Telegram Kill Switch") -> dict[str, Any]:
        return await self._post("/api/worker/kill-switch", {"reason": reason})

    async def update_sl_tp(self, symbol: str | None = None, stop_loss: float | None = None, take_profit: float | None = None) -> dict[str, Any]:
        body: dict[str, Any] = {}
        if symbol:
            body["symbol"] = symbol
        if stop_loss is not None:
            body["stopLoss"] = stop_loss
        if take_profit is not None:
            body["takeProfit"] = take_profit
        return await self._post("/api/worker/position/tpsl", body)

    async def move_sl_breakeven(self, symbol: str) -> dict[str, Any]:
        return await self._post("/api/worker/position/breakeven", {"symbol": symbol})

    async def trail_sl(self, symbol: str, trail_pct: float = 0.5) -> dict[str, Any]:
        return await self._post("/api/worker/position/trail", {"symbol": symbol, "trailPct": trail_pct})

    async def set_approval_mode(self, enabled: bool) -> dict[str, Any]:
        return await self._post("/api/worker/mode", {"approvalMode": enabled})

    async def set_shadow_mode(self, enabled: bool) -> dict[str, Any]:
        return await self._post("/api/worker/mode", {"shadowMode": enabled})

    async def toggle_instrument(self, symbol: str, enabled: bool | None = None) -> dict[str, Any]:
        return await self._post("/api/worker/instrument-toggle", {"symbol": symbol, "enabled": enabled})

    async def ask_brain_chat(self, message: str, chat_id: str) -> dict[str, Any]:
        # Allow enough headroom for local Ollama (chatAgent.ts uses a 35s LLM timeout)
        return await self._post("/api/worker/chat", {"message": message, "chatId": chat_id}, timeout=45.0)

    async def list_hitl_pending(self) -> list[dict[str, Any]]:
        res = await self._get("/api/worker/hitl/pending")
        return list(res.get("proposals") or [])

    async def resolve_hitl(self, proposal_id: str, decision: str) -> dict[str, Any]:
        return await self._post("/api/worker/hitl/resolve", {"proposalId": proposal_id, "decision": decision})

    async def scan_setups(self, timeframe: str = "15m", market: str = "ALL") -> dict[str, Any]:
        return await self._get("/api/setups/scan", params={"timeframe": timeframe, "market": market}, timeout=15.0)

    async def get_orderflow(self, symbol: str | None = None) -> dict[str, Any]:
        params = {"symbol": symbol} if symbol else {}
        return await self._get("/api/orderflow/snapshot", params=params, timeout=10.0)

    async def get_india_pulse(self) -> dict[str, Any]:
        import asyncio
        ov_task = self._get("/api/india/overview", timeout=12.0)
        inst_task = self._get("/api/india/institutional", timeout=12.0)
        deriv_task = self._get("/api/india/derivatives", params={"symbol": "NIFTY"}, timeout=12.0)
        ov, inst, deriv = await asyncio.gather(ov_task, inst_task, deriv_task, return_exceptions=True)
        return {
            "overview": ov if isinstance(ov, dict) else {},
            "institutional": inst if isinstance(inst, dict) else {},
            "derivatives": deriv if isinstance(deriv, dict) else {},
        }

    async def get_performance(self) -> dict[str, Any]:
        return await self._get("/api/analytics/performance", timeout=10.0)

    async def get_history(self) -> dict[str, Any]:
        return await self._get("/api/worker/history", timeout=10.0)

    async def get_rejections(self) -> dict[str, Any]:
        return await self._get("/api/worker/rejections", params={"limit": 10}, timeout=10.0)

    async def get_strategies(self) -> dict[str, Any]:
        return await self._get("/api/strategies", timeout=10.0)

    async def set_strategy(self, strategy_id: str) -> dict[str, Any]:
        return await self._post("/api/worker/configure", {"strategyId": strategy_id}, timeout=10.0)

    async def get_predictions(self, symbols: list[str] | None = None) -> dict[str, Any]:
        params = {"symbols": ",".join(symbols)} if symbols else {}
        return await self._get("/api/predictions", params=params, timeout=15.0)

    async def get_learning_status(self) -> dict[str, Any]:
        return await self._get("/api/learning/status", timeout=10.0)

    async def run_learning_experiment(self, symbol: str | None = None) -> dict[str, Any]:
        return await self._post("/api/learning/experiment", {"symbol": symbol} if symbol else {}, timeout=20.0)

    async def analyze_dex(self, mint: str) -> dict[str, Any]:
        return await self._get("/api/dex/analyze", params={"mint": mint}, timeout=15.0)

    async def execute_manual_order(self, symbol: str, action: str) -> dict[str, Any]:
        return await self._post("/api/webhook/tradingview", {"symbol": symbol, "action": action.upper(), "source": "TelegramControl"}, timeout=12.0)

    async def get_superbrain(self, symbol: str | None = None, timeframe: str = "1h") -> dict[str, Any]:
        params = {"timeframe": timeframe}
        if symbol:
            params["symbol"] = symbol
        return await self._get("/api/superbrain/evaluate", params=params, timeout=30.0)


class MockDryRunControlBus(ControlBusProtocol):
    """Zero-capital interactive simulator for `--test-telegram` verification."""

    def __init__(self, hitl_timeout_sec: int = 90):
        self.hitl_timeout_sec = hitl_timeout_sec
        self.state: dict[str, Any] = {
            "running": True,
            "paused": False,
            "pauseUntil": None,
            "approvalMode": True,
            "shadowMode": True,
            "circuitBreakerTriggered": False,
            "symbol": "XAU/USD",
            "timeframe": "15m",
            "strategyName": "Multi-Agent Confluence + Macro Brain",
            "initialBalance": 100000.0,
            "cashBalance": 84200.0,
            "equity": 102480.0,
            "realizedPnl": 1820.0,
            "unrealizedPnl": 660.0,
            "unrealizedPnlPercent": 0.66,
            "winRate": 64.5,
            "maxConcurrentPositions": 5,
            "disabledInstruments": [],
            "priceBySymbol": {"XAU/USD": 2668.4, "NIFTY50": 24420.0, "CRUDEOIL": 6310.0},
            "positions": [
                {
                    "id": "mock-pos-1",
                    "symbol": "XAU/USD",
                    "side": "LONG",
                    "amount": 10.0,
                    "entryPrice": 2642.0,
                    "stopLoss": 2628.0,
                    "takeProfit": 2698.0,
                    "entryTime": int(time.time() * 1000) - 3600_000,
                },
                {
                    "id": "mock-pos-2",
                    "symbol": "CRUDEOIL",
                    "side": "LONG",
                    "amount": 4.0,
                    "entryPrice": 6211.0,
                    "stopLoss": 6160.0,
                    "takeProfit": 6420.0,
                    "entryTime": int(time.time() * 1000) - 1800_000,
                },
            ],
            "trades": [{"id": "t1", "symbol": "NIFTY50", "type": "LONG", "pnl": 1820.0, "pnlPercent": 1.82}],
            "riskConfig": {
                "riskPerTradePercent": 0.5,
                "maxDailyLossPercent": 2.0,
                "maxOpenPositions": 5,
                "minRiskRewardRatio": 2.0,
                "maxPositionAllocationPercent": 20.0,
            },
            "riskState": {
                "dailyPnl": 2480.0,
                "dailyPnlPercent": 2.48,
                "portfolioHeatPercent": 1.15,
                "dailyTradesCount": 3,
                "consecutiveLosses": 0,
                "emergencyShutdown": False,
            },
            "lastMarketRegime": {"regime": "RISK_ON", "summary": "Macro dovish easing + safe-haven Gold bid"},
        }
        self.pending_proposals: list[dict[str, Any]] = []
        self.inject_sample_hitl_proposal()

    @property
    def is_dry_run(self) -> bool:
        return True

    def inject_sample_hitl_proposal(self, symbol: str = "NIFTY50", ttl_sec: int | None = None) -> dict[str, Any]:
        ttl = ttl_sec if ttl_sec is not None else self.hitl_timeout_sec
        now_ms = int(time.time() * 1000)
        prop = {
            "proposalId": f"mock_hitl_{uuid.uuid4().hex[:8]}",
            "symbol": symbol,
            "side": "LONG",
            "timeframe": "15m",
            "entryPrice": 24420.0 if symbol == "NIFTY50" else 2668.4,
            "stopLoss": 24310.0 if symbol == "NIFTY50" else 2648.0,
            "takeProfit": 24690.0 if symbol == "NIFTY50" else 2715.0,
            "convictionScore": 84,
            "macroCatalyst": "Cooling CPI & RBI liquidity easing supporting Nifty/BankNifty",
            "debateSummary": "Bull 0.86 vs Bear 0.42 (low priced-in risk)",
            "reason": "VWAP reclaim + OrderFlow delta surge + RISK_ON macro tailwind",
            "createdAtMs": now_ms,
            "expiresAtMs": now_ms + int(ttl * 1000),
            "status": "PENDING",
        }
        self.pending_proposals.insert(0, prop)
        return prop

    async def get_status(self) -> dict[str, Any]:
        return dict(self.state)

    async def get_brain(self, symbol: str | None = None, timeframe: str | None = None) -> dict[str, Any]:
        return {
            "symbol": symbol or self.state["symbol"],
            "timeframe": timeframe or "15m",
            "regime": "RISK_ON (Mock Dry-Run)",
            "macroIntelligence": {
                "macro_regime": {
                    "regime": "RISK_ON",
                    "central_bank_stance": "DOVISH",
                    "geopolitical_risk_score": 0.28,
                    "summary": "India Macro RISK_ON, Gold supported by lower real yields, Brent steady, mild FII inflow.",
                },
                "asset_impacts": {
                    "XAU/USD": {"direction": "BULLISH", "conviction": 0.84, "time_horizon": "MACRO_WEEKS", "rationale": "Real yields falling on dovish central bank guidance"},
                    "NIFTY50": {"direction": "BULLISH", "conviction": 0.78, "time_horizon": "SWING_DAYS", "rationale": "FII net inflows + bank earnings beat"},
                },
            },
            "verdictPanel": {"score": 82, "verdict": "STRONG BUY", "action": "BUY"},
        }

    async def get_macro_intel(self, refresh: bool = False) -> dict[str, Any]:
        brain = await self.get_brain()
        return {"shadowMode": self.state["shadowMode"], "report": brain["macroIntelligence"]}

    async def get_chart_data(self, symbol: str | None = None, timeframe: str | None = None) -> dict[str, Any]:
        sym = symbol or self.state["symbol"]
        tf = timeframe or "15m"
        base = float(self.state["priceBySymbol"].get(sym, 2650.0))
        step = base * 0.0025
        now_ms = int(time.time() * 1000)
        candles = []
        px = base - step * 10
        for i in range(60):
            drift = math.sin(i / 5.5) * step + step * 0.25
            o = px
            c = max(1.0, o + drift)
            h = max(o, c) + step * 0.65
            l = min(o, c) - step * 0.55
            candles.append({"timestamp": now_ms - (60 - i) * 900_000, "open": round(o, 2), "high": round(h, 2), "low": round(l, 2), "close": round(c, 2), "volume": 1200 + (i % 7) * 280})
            px = c
        pos = next((p for p in self.state["positions"] if p["symbol"] == sym), None)
        return {
            "symbol": sym,
            "timeframe": tf,
            "candles": candles,
            "regime": "RISK_ON",
            "diagnostics": {"liquidity": {"sellSideLiquidity": round(base * 0.992, 2), "buySideLiquidity": round(base * 1.012, 2)}},
            "position": pos,
        }

    async def get_risk(self) -> dict[str, Any]:
        return {"riskConfig": self.state["riskConfig"], "riskState": self.state["riskState"]}

    async def update_risk(self, updates: dict[str, Any]) -> dict[str, Any]:
        self.state["riskConfig"].update({k: v for k, v in updates.items() if v is not None})
        if "maxOpenPositions" in updates:
            self.state["maxConcurrentPositions"] = int(updates["maxOpenPositions"])
        return {"riskConfig": self.state["riskConfig"], "riskState": self.state["riskState"], "state": self.state}

    async def pause_bot(self, reason: str = "Paused via Telegram") -> dict[str, Any]:
        self.state["paused"] = True
        self.state["pauseUntil"] = None
        return dict(self.state)

    async def pause_for_minutes(self, minutes: int, reason: str = "Timed pause via Telegram") -> dict[str, Any]:
        self.state["paused"] = True
        self.state["pauseUntil"] = int(time.time() * 1000) + minutes * 60_000
        return dict(self.state)

    async def resume_bot(self) -> dict[str, Any]:
        self.state["paused"] = False
        self.state["pauseUntil"] = None
        self.state["circuitBreakerTriggered"] = False
        self.state["riskState"]["emergencyShutdown"] = False
        return dict(self.state)

    async def close_position(self, symbol: str, ratio: float = 1.0, reason: str = "Telegram close") -> dict[str, Any]:
        for idx, pos in enumerate(self.state["positions"]):
            if pos["symbol"] == symbol or symbol == "PRIMARY":
                if ratio >= 0.99:
                    self.state["positions"].pop(idx)
                else:
                    pos["amount"] = round(pos["amount"] * (1.0 - ratio), 4)
                return {"ok": True, "state": self.state}
        return {"ok": False, "error": f"No open position {symbol}", "state": self.state}

    async def close_all_positions(self, reason: str = "Telegram close all") -> dict[str, Any]:
        cnt = len(self.state["positions"])
        self.state["positions"] = []
        return {"ok": True, "closedCount": cnt, "state": self.state}

    async def kill_switch(self, reason: str = "Telegram Kill Switch") -> dict[str, Any]:
        cnt = len(self.state["positions"])
        self.state["positions"] = []
        self.state["paused"] = True
        self.state["circuitBreakerTriggered"] = True
        self.state["riskState"]["emergencyShutdown"] = True
        return {"ok": True, "closedCount": cnt, "state": self.state}

    async def update_sl_tp(self, symbol: str | None = None, stop_loss: float | None = None, take_profit: float | None = None) -> dict[str, Any]:
        for pos in self.state["positions"]:
            if not symbol or pos["symbol"] == symbol:
                if stop_loss is not None:
                    pos["stopLoss"] = stop_loss
                if take_profit is not None:
                    pos["takeProfit"] = take_profit
                return dict(self.state)
        return dict(self.state)

    async def move_sl_breakeven(self, symbol: str) -> dict[str, Any]:
        for pos in self.state["positions"]:
            if pos["symbol"] == symbol or symbol == "PRIMARY":
                pos["stopLoss"] = pos["entryPrice"]
                return {"ok": True, "stopLoss": pos["stopLoss"], "state": self.state}
        return {"ok": False, "error": f"No position {symbol}", "state": self.state}

    async def trail_sl(self, symbol: str, trail_pct: float = 0.5) -> dict[str, Any]:
        for pos in self.state["positions"]:
            if pos["symbol"] == symbol or symbol == "PRIMARY":
                mark = float(self.state["priceBySymbol"].get(pos["symbol"], pos["entryPrice"]))
                pos["stopLoss"] = round(mark * (1 - trail_pct / 100.0), 2)
                return {"ok": True, "stopLoss": pos["stopLoss"], "state": self.state}
        return {"ok": False, "error": f"No position {symbol}", "state": self.state}

    async def set_approval_mode(self, enabled: bool) -> dict[str, Any]:
        self.state["approvalMode"] = bool(enabled)
        return dict(self.state)

    async def set_shadow_mode(self, enabled: bool) -> dict[str, Any]:
        self.state["shadowMode"] = bool(enabled)
        return dict(self.state)

    async def toggle_instrument(self, symbol: str, enabled: bool | None = None) -> dict[str, Any]:
        disabled = set(self.state["disabledInstruments"])
        if enabled is True or (enabled is None and symbol in disabled):
            disabled.discard(symbol)
        else:
            disabled.add(symbol)
        self.state["disabledInstruments"] = sorted(disabled)
        return dict(self.state)

    async def ask_brain_chat(self, message: str, chat_id: str) -> dict[str, Any]:
        return {
            "reply": (
                f"🧠 **Mock Brain Analysis**\n"
                f"- Query: _{message}_\n"
                f"- Active Regime: `RISK_ON` (Dovish central banks, Gold bullish, Nifty supported by FII inflow)\n"
                f"- Open Positions: {len(self.state['positions'])} | Equity: `${self.state['equity']:,.2f}` (+₹/eq `{self.state['unrealizedPnl']:+.2f}`)"
            )
        }

    async def list_hitl_pending(self) -> list[dict[str, Any]]:
        now_ms = int(time.time() * 1000)
        for p in self.pending_proposals:
            if p["status"] == "PENDING" and now_ms > p["expiresAtMs"]:
                p["status"] = "EXPIRED"
        return [p for p in self.pending_proposals if p["status"] == "PENDING"]

    async def resolve_hitl(self, proposal_id: str, decision: str) -> dict[str, Any]:
        now_ms = int(time.time() * 1000)
        prop = next((p for p in self.pending_proposals if p["proposalId"] == proposal_id), None)
        if not prop:
            return {"ok": False, "reason": "Proposal not found."}
        if prop["status"] == "EXPIRED" or now_ms > prop["expiresAtMs"]:
            prop["status"] = "EXPIRED"
            return {"ok": False, "expired": True, "executed": False, "reason": "⏱️ Expired (Not Executed)", "proposal": prop}
        if decision == "SKIP":
            prop["status"] = "SKIPPED"
            return {"ok": True, "executed": False, "reason": f"Skipped {prop['symbol']}", "proposal": prop}

        prop["status"] = "EXECUTED_HALF" if decision == "HALF" else "EXECUTED_FULL"
        amt = 1.0 if decision == "HALF" else 2.0
        self.state["positions"].append({
            "id": f"pos_{prop['proposalId']}",
            "symbol": prop["symbol"],
            "side": prop["side"],
            "amount": amt,
            "entryPrice": prop["entryPrice"],
            "stopLoss": prop["stopLoss"],
            "takeProfit": prop["takeProfit"],
            "entryTime": now_ms,
        })
        return {"ok": True, "executed": True, "reason": f"Dry-run filled {decision} {prop['symbol']} ({prop['side']})", "proposal": prop}

    async def scan_setups(self, timeframe: str = "15m", market: str = "ALL") -> dict[str, Any]:
        return {
            "timeframe": timeframe,
            "market": market,
            "setups": [
                {"symbol": "XAU/USD", "price": 2668.4, "signal": {"type": "BUY"}, "diagnostics": {"score": 84, "entryQuality": "A+ ENTRY", "suggestedStopLoss": 2642.0, "suggestedTakeProfit": 2720.0}},
                {"symbol": "NIFTY50", "price": 24420.0, "signal": {"type": "BUY"}, "diagnostics": {"score": 78, "entryQuality": "STRONG", "suggestedStopLoss": 24310.0, "suggestedTakeProfit": 24690.0}},
                {"symbol": "BTC/USDT", "price": 94250.0, "signal": {"type": "HOLD"}, "diagnostics": {"score": 61, "entryQuality": "WATCH", "suggestedStopLoss": 92800.0, "suggestedTakeProfit": 96800.0}},
            ],
        }

    async def get_orderflow(self, symbol: str | None = None) -> dict[str, Any]:
        sym = symbol or self.state["symbol"]
        return {
            "ok": True,
            "symbol": sym,
            "snapshot": {
                "symbol": sym,
                "cvd": 1842.5,
                "deltaPercent": 14.8,
                "imbalanceRatio": 1.62,
                "pocPrice": self.state["priceBySymbol"].get(sym, 2665.0),
                "bias": "BULLISH_ABSORPTION",
                "bigTradesCount": 7,
                "source": "mock_orderflow",
            },
        }

    async def get_india_pulse(self) -> dict[str, Any]:
        return {
            "overview": {
                "indices": [
                    {"symbol": "NIFTY50", "price": 24420.0, "changePercent": 0.68},
                    {"symbol": "BANKNIFTY", "price": 52180.0, "changePercent": 0.92},
                    {"symbol": "SENSEX", "price": 80640.0, "changePercent": 0.61},
                ],
                "vix": {"value": 13.45, "regime": "LOW_VOL"},
            },
            "institutional": {"fiiNetCr": 1420.5, "diiNetCr": 890.2, "bias": "NET_BUYERS"},
            "derivatives": {"pcr": 1.18, "maxPain": 24400, "sentiment": "BULLISH_SUPPORT"},
        }

    async def get_performance(self) -> dict[str, Any]:
        return {
            "report": {"totalTrades": 14, "winningTrades": 9, "losingTrades": 5, "winRate": 64.3, "netPnl": 2480.0, "netPnlPercent": 2.48, "profitFactor": 2.15, "sharpeRatio": 1.94, "sortinoRatio": 2.41, "maxDrawdownPercent": 1.12},
            "ordersCount": 28,
            "rejectionsCount": 4,
        }

    async def get_history(self) -> dict[str, Any]:
        return {"trades": self.state["trades"]}

    async def get_rejections(self) -> dict[str, Any]:
        return {"rejections": [{"symbol": "ETH/USDT", "action": "BUY", "reasons": ["RVOL 0.72x below 1.15x threshold"], "timestamp": int(time.time() * 1000)}]}

    async def get_strategies(self) -> dict[str, Any]:
        return {
            "strategies": [
                {"id": "multi_agent_council", "name": "Multi-Agent Council"},
                {"id": "ema_vwap_liquidity", "name": "EMA VWAP Liquidity"},
                {"id": "order_flow_footprint", "name": "Order Flow Footprint"},
                {"id": "alpha_quant_supertrend", "name": "AlphaQuant Supertrend"},
            ]
        }

    async def set_strategy(self, strategy_id: str) -> dict[str, Any]:
        self.state["strategyId"] = strategy_id
        self.state["strategyName"] = strategy_id.replace("_", " ").title()
        return dict(self.state)

    async def get_predictions(self, symbols: list[str] | None = None) -> dict[str, Any]:
        return {
            "predictions": [
                {"symbol": "XAU/USD", "direction": "BULLISH", "confidence": 82, "targetPrice": 2710.0, "rationale": "Real yields falling + liquidity sweep reclaim"},
                {"symbol": "NIFTY50", "direction": "BULLISH", "confidence": 75, "targetPrice": 24680.0, "rationale": "FII inflows + Banking strength"},
            ]
        }

    async def get_learning_status(self) -> dict[str, Any]:
        return {"championVersionId": "v3.2-prod", "championScore": 78.4, "challengersCount": 2, "totalExperiments": 19}

    async def run_learning_experiment(self, symbol: str | None = None) -> dict[str, Any]:
        return {"experiment": {"summary": f"Tested {symbol or 'XAU/USD'} threshold sweep: OOS Sharpe +0.18"}, "recommendedForApproval": False, "reason": "Champion remains superior OOS"}

    async def analyze_dex(self, mint: str) -> dict[str, Any]:
        return {"mint": mint, "symbol": "SOL-TOKEN", "safetyScore": 74, "riskLevel": "MEDIUM", "liquidityUsd": 420000, "flags": ["Mint authority disabled"]}

    async def execute_manual_order(self, symbol: str, action: str) -> dict[str, Any]:
        px = float(self.state["priceBySymbol"].get(symbol, 2650.0))
        self.state["positions"].append({"id": f"man_{uuid.uuid4().hex[:6]}", "symbol": symbol, "side": "LONG" if action.upper() == "BUY" else "SHORT", "amount": 1.0, "entryPrice": px, "stopLoss": round(px * 0.99, 2), "takeProfit": round(px * 1.025, 2), "entryTime": int(time.time() * 1000)})
        return {"ok": True, "symbol": symbol, "action": action, "entryPrice": px, "state": self.state}

    async def get_superbrain(self, symbol: str | None = None, timeframe: str = "1h") -> dict[str, Any]:
        sym = symbol or self.state["symbol"]
        return {
            "ok": True,
            "decision": {
                "symbol": sym,
                "timeframe": timeframe,
                "shadow_mode": self.state["shadowMode"],
                "final_action": "BUY",
                "live_action": "HOLD" if self.state["shadowMode"] else "BUY",
                "ensemble_score": 82.4,
                "approved_size_pct": 0.65,
                "regime": "RISK_ON",
                "qlib_alpha": {"alpha_score": 0.64, "expected_return_pct": 0.92, "model_backend": "qlib_alpha158_lightgbm_isolated"},
                "research_verdict": {"direction": "BULLISH", "conviction": 0.78},
                "committee_verdict": {"approved": True},
                "exit_plan": {"stop_loss": 2635.0, "take_profit_tier1": 2705.0, "trailing_stop_offset_pct": 0.85},
            },
        }
