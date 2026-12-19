"""Unified Super-Brain Ensemble Router (`brain/ensemble_brain.py`).

Weighted 4-Step Ensemble & Gatekeeper Pipeline unifying:
  1. OpenBB Unified Data & Macro Bridge (`integrations/adapters/openbb_data.py`)
  2. Microsoft Qlib Alpha158 + Isolated LightGBM (`integrations/adapters/qlib_alpha.py`)
  3. TradingAgents Research & Adversarial Debate (`integrations/adapters/tradingagents_bridge.py`)
  4. AI-Hedge-Fund Multi-Persona & Risk Committee (`integrations/adapters/hedge_fund_committee.py`)
  5. Freqtrade Execution Discipline, FreqAI & Lookahead Auditor (`integrations/adapters/freqtrade_core.py`)

Includes SQLite-backed `DynamicWeightStore` automatically shifting voting weights toward
outperforming modules per regime, plus strict `SHADOW_MODE=true` execution safety.
"""

from __future__ import annotations

import math
import os
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

from integrations.adapters.freqtrade_core import FreqtradeExecutionCore, SmartExitPlan
from integrations.adapters.hedge_fund_committee import CommitteeVerdict, HedgeFundCommittee
from integrations.adapters.openbb_data import MacroIndicatorSnapshot, OpenBBDataBridge
from integrations.adapters.qlib_alpha import QlibAlphaEngine, QlibAlphaSignal
from integrations.adapters.tradingagents_bridge import ResearchVerdict, TradingAgentsBridge


DEFAULT_MODULE_WEIGHTS: dict[str, float] = {
    "trend": 1.0,
    "mean_rev": 0.9,
    "quant": 1.25,
    "macro": 1.15,
}


class SuperBrainDecision(BaseModel):
    schema_version: str = "1.0.0"
    decision_id: str
    timestamp_utc: str
    symbol: str
    timeframe: str
    shadow_mode: bool = True
    final_action: Literal["BUY", "SELL", "HOLD"]
    live_action: Literal["BUY", "SELL", "HOLD"]
    ensemble_score: float = Field(ge=0.0, le=100.0)
    approved_size_pct: float = Field(ge=0.0, le=25.0)
    regime: str
    veto_reasons: list[str] = Field(default_factory=list)
    module_weights: dict[str, float] = Field(default_factory=dict)
    macro: MacroIndicatorSnapshot
    qlib_alpha: QlibAlphaSignal
    research_verdict: ResearchVerdict
    committee_verdict: CommitteeVerdict
    exit_plan: SmartExitPlan


class DynamicWeightStore:
    """SQLite persistent performance ledger adjusting module weights by OOS Sharpe & WinRate."""

    def __init__(self, db_path: str | Path | None = None):
        root = Path(__file__).resolve().parents[1]
        self.db_path = Path(db_path) if db_path else (root / "data" / "superbrain_weights.db")
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        return sqlite3.connect(str(self.db_path))

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS module_outcomes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ts_utc TEXT NOT NULL,
                    regime TEXT NOT NULL,
                    module_name TEXT NOT NULL,
                    return_pct REAL NOT NULL,
                    win INTEGER NOT NULL
                )
                """
            )
            conn.commit()

    def record_outcome(self, module_name: str, return_pct: float, regime: str = "ALL") -> None:
        now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO module_outcomes (ts_utc, regime, module_name, return_pct, win) VALUES (?, ?, ?, ?, ?)",
                (now_iso, regime.upper(), module_name, float(return_pct), 1 if return_pct > 0 else 0),
            )
            conn.commit()

    def get_dynamic_weights(self, regime: str = "ALL") -> dict[str, float]:
        """Compute regime-aware adaptive module weights clamped inside [0.40, 1.85]."""
        weights = dict(DEFAULT_MODULE_WEIGHTS)
        with self._connect() as conn:
            for mod, base_w in DEFAULT_MODULE_WEIGHTS.items():
                rows = conn.execute(
                    "SELECT return_pct, win FROM module_outcomes WHERE module_name=? AND (regime=? OR regime='ALL') ORDER BY id DESC LIMIT 40",
                    (mod, regime.upper()),
                ).fetchall()
                if len(rows) < 5:
                    continue
                rets = [float(r[0]) for r in rows]
                wins = sum(int(r[1]) for r in rows)
                win_rate = wins / len(rows)
                mean_r = sum(rets) / len(rets)
                var = sum((x - mean_r) ** 2 for x in rets) / max(1, len(rets) - 1)
                sharpe_proxy = mean_r / max(0.05, math.sqrt(var))
                gross_win = sum(x for x in rets if x > 0)
                gross_loss = abs(sum(x for x in rets if x < 0))
                pf = gross_win / max(0.05, gross_loss)

                adj = 1.0 + (win_rate - 0.5) * 0.6 + max(-0.3, min(0.45, sharpe_proxy * 0.25)) + max(-0.2, min(0.3, (pf - 1.0) * 0.15))
                weights[mod] = round(max(0.40, min(1.85, base_w * adj)), 3)
        return weights


class SuperBrainEnsemble:
    """Master 5-Repo Ensemble Router & Gatekeeper."""

    def __init__(self, data_dir: str | Path | None = None):
        root = Path(__file__).resolve().parents[1]
        self.data_dir = Path(data_dir) if data_dir else (root / "data")
        self.openbb = OpenBBDataBridge(data_dir=self.data_dir)
        self.qlib = QlibAlphaEngine(horizon_bars=3)
        self.research = TradingAgentsBridge(data_dir=self.data_dir)
        self.committee = HedgeFundCommittee()
        self.freqtrade = FreqtradeExecutionCore()
        self.weights_db = DynamicWeightStore(self.data_dir / "superbrain_weights.db")

    def evaluate(
        self,
        symbol: str = "XAU/USD",
        timeframe: str = "1h",
        candles: list[dict[str, Any]] | None = None,
        offline: bool = False,
        disable_llm: bool = True,
        use_isolated_lgbm: bool = True,
        open_positions_count: int = 0,
        current_daily_loss_pct: float = 0.0,
        current_drawdown_pct: float = 0.0,
        current_heat_pct: float = 0.0,
        shadow_mode_override: bool | None = None,
    ) -> SuperBrainDecision:
        shadow_mode = (
            shadow_mode_override
            if shadow_mode_override is not None
            else (os.getenv("SHADOW_MODE", "true").strip().lower() in {"1", "true", "yes"})
        )

        # Step 1: Data Layer (OpenBB + Broker OHLCV)
        bundle = self.openbb.get_bundle(symbol=symbol, timeframe=timeframe, candles=candles, offline=offline)
        bars = bundle.candles

        # Step 2: Quant Signal Generation (Qlib Alpha158 + LightGBM)
        qlib_sig = self.qlib.predict_alpha(
            symbol=symbol,
            candles=bars,
            use_isolated_lgbm=use_isolated_lgbm,
        )
        if self.freqtrade.is_retrain_due(symbol) and qlib_sig.feature_count > 0:
            self.freqtrade.mark_retrained(symbol)

        # Step 3: AI Research & Adversarial Debate (TradingAgents)
        research_verdict = self.research.evaluate(
            symbol=symbol,
            candles=bars,
            macro=bundle.macro,
            qlib_alpha_score=qlib_sig.alpha_score,
            offline=offline,
            disable_llm=disable_llm,
        )

        # Load dynamic SQLite weights tuned by historical accuracy in current regime
        dyn_weights = self.weights_db.get_dynamic_weights(regime=research_verdict.macro_regime)

        # Step 3b: Multi-Persona & Risk Manager Committee (ai-hedge-fund)
        committee_verdict = self.committee.evaluate(
            symbol=symbol,
            candles=bars,
            qlib_alpha=qlib_sig.alpha_score,
            research_dir=research_verdict.direction,
            research_conviction=research_verdict.conviction,
            open_positions_count=open_positions_count,
            current_daily_loss_pct=current_daily_loss_pct,
            current_drawdown_pct=current_drawdown_pct,
            current_heat_pct=current_heat_pct,
            strategy_weights=dyn_weights,
        )

        # Step 4: Freqtrade Execution Discipline, Stoploss Guard & Smart Exits
        vetoes = list(committee_verdict.veto_reasons)
        if self.freqtrade.is_instrument_guarded(symbol):
            vetoes.append(f"Freqtrade StoplossGuard active for {symbol}")

        final_action = committee_verdict.consensus_action if not vetoes else "HOLD"
        exit_plan = self.freqtrade.compute_exit_plan(symbol=symbol, side=final_action if final_action != "HOLD" else "LONG", candles=bars)
        live_action: Literal["BUY", "SELL", "HOLD"] = "HOLD" if shadow_mode else final_action

        return SuperBrainDecision(
            decision_id=f"sb_{uuid.uuid4().hex[:10]}",
            timestamp_utc=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            symbol=symbol,
            timeframe=timeframe,
            shadow_mode=shadow_mode,
            final_action=final_action,
            live_action=live_action,
            ensemble_score=committee_verdict.consensus_score,
            approved_size_pct=committee_verdict.approved_size_pct if final_action != "HOLD" else 0.0,
            regime=research_verdict.macro_regime,
            veto_reasons=vetoes,
            module_weights=dyn_weights,
            macro=bundle.macro,
            qlib_alpha=qlib_sig,
            research_verdict=research_verdict,
            committee_verdict=committee_verdict,
            exit_plan=exit_plan,
        )
