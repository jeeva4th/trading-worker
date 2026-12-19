"""Adapter 5: Freqtrade Execution Discipline, FreqAI Retrain Controller & Lookahead Bias Auditor (`adapters/freqtrade_core.py`).

Ports asset-agnostic profitability and validation architectures from
`integrations/external_repos/freqtrade/freqtrade/`:
  1. FreqAI rolling retrain cadence manager
  2. Lookahead / recursive bias truncated-prefix invariance auditor
  3. Volatility-scaled Smart Exit Plan (trailing stop + multi-tier ROI + stoploss guard)
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, Callable

import numpy as np
from pydantic import BaseModel, Field

REPO_PATH = Path(__file__).resolve().parents[1] / "external_repos" / "freqtrade"


class LookaheadAuditResult(BaseModel):
    passed: bool
    checked_indices: list[int] = Field(default_factory=list)
    max_drift: float = 0.0
    mismatches: list[str] = Field(default_factory=list)


class SmartExitPlan(BaseModel):
    symbol: str
    side: str
    entry_price: float
    stop_loss: float
    take_profit_tier1: float
    take_profit_tier2: float
    trailing_stop_offset_pct: float
    stoploss_guard_paused: bool = False
    retrain_due: bool = False
    freqtrade_repo_present: bool = False


class FreqtradeExecutionCore:
    """FreqAI retrain discipline, zero-leakage auditor, and volatility-scaled exits."""

    def __init__(
        self,
        retrain_interval_hours: float = 6.0,
        stoploss_guard_limit: int = 2,
        cooldown_minutes: int = 45,
    ):
        self.retrain_interval_sec = retrain_interval_hours * 3600.0
        self.stoploss_guard_limit = stoploss_guard_limit
        self.cooldown_sec = cooldown_minutes * 60.0
        self.last_retrain_by_symbol: dict[str, float] = {}
        self.consecutive_sl_by_symbol: dict[str, int] = {}
        self.paused_until_by_symbol: dict[str, float] = {}
        self.repo_present = REPO_PATH.exists()

    def is_retrain_due(self, symbol: str) -> bool:
        last = self.last_retrain_by_symbol.get(symbol)
        return last is None or (time.time() - last) >= self.retrain_interval_sec

    def mark_retrained(self, symbol: str) -> None:
        self.last_retrain_by_symbol[symbol] = time.time()

    def record_trade_outcome(self, symbol: str, hit_stoploss: bool) -> None:
        if hit_stoploss:
            cnt = self.consecutive_sl_by_symbol.get(symbol, 0) + 1
            self.consecutive_sl_by_symbol[symbol] = cnt
            if cnt >= self.stoploss_guard_limit:
                self.paused_until_by_symbol[symbol] = time.time() + self.cooldown_sec
        else:
            self.consecutive_sl_by_symbol[symbol] = 0

    def is_instrument_guarded(self, symbol: str) -> bool:
        until = self.paused_until_by_symbol.get(symbol, 0.0)
        return time.time() < until

    @staticmethod
    def compute_atr(candles: list[dict[str, Any]], period: int = 14) -> float:
        if len(candles) < 2:
            return 0.0
        trs: list[float] = []
        for i in range(max(1, len(candles) - period), len(candles)):
            hi = float(candles[i]["high"])
            lo = float(candles[i]["low"])
            pc = float(candles[i - 1]["close"])
            trs.append(max(hi - lo, abs(hi - pc), abs(lo - pc)))
        return float(np.mean(trs)) if trs else 0.0

    def compute_exit_plan(
        self,
        symbol: str,
        side: str,
        candles: list[dict[str, Any]],
        entry_price: float | None = None,
    ) -> SmartExitPlan:
        px = float(entry_price or (candles[-1]["close"] if candles else 0.0))
        atr = max(px * 0.0025, self.compute_atr(candles, 14))
        is_long = side.upper() in {"BUY", "LONG"}

        if is_long:
            sl = px - 1.65 * atr
            tp1 = px + 2.2 * atr
            tp2 = px + 3.8 * atr
        else:
            sl = px + 1.65 * atr
            tp1 = px - 2.2 * atr
            tp2 = px - 3.8 * atr

        trail_pct = round(max(0.20, min(4.0, (1.4 * atr / max(1e-9, px)) * 100.0)), 3)
        return SmartExitPlan(
            symbol=symbol,
            side=side.upper(),
            entry_price=round(px, 4),
            stop_loss=round(sl, 4),
            take_profit_tier1=round(tp1, 4),
            take_profit_tier2=round(tp2, 4),
            trailing_stop_offset_pct=trail_pct,
            stoploss_guard_paused=self.is_instrument_guarded(symbol),
            retrain_due=self.is_retrain_due(symbol),
            freqtrade_repo_present=self.repo_present,
        )

    @staticmethod
    def audit_lookahead_bias(
        candles: list[dict[str, Any]],
        feature_fn: Callable[[list[dict[str, Any]]], np.ndarray],
        checkpoints: tuple[int, ...] = (80, 110, 140),
        tolerance: float = 1e-7,
    ) -> LookaheadAuditResult:
        """Freqtrade LookaheadBias verification: truncating future bars must NOT change past row values."""
        if len(candles) < max(checkpoints) + 10:
            return LookaheadAuditResult(passed=False, mismatches=["Insufficient candles for lookahead audit"])

        full_matrix = feature_fn(candles)
        mismatches: list[str] = []
        max_drift = 0.0
        checked: list[int] = []

        for cp in checkpoints:
            prefix_matrix = feature_fn(candles[:cp])
            idx = cp - 1
            row_prefix = prefix_matrix[idx]
            row_full = full_matrix[idx]
            drift = float(np.max(np.abs(row_prefix - row_full)))
            max_drift = max(max_drift, drift)
            checked.append(cp)
            if drift > tolerance:
                mismatches.append(f"Checkpoint {cp}: drift={drift:.6g} > {tolerance}")

        return LookaheadAuditResult(
            passed=len(mismatches) == 0,
            checked_indices=checked,
            max_drift=max_drift,
            mismatches=mismatches,
        )
