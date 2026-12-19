"""Adapter 4: virattt/ai-hedge-fund Multi-Persona & Risk Manager Committee (`adapters/hedge_fund_committee.py`).

Adapts `integrations/external_repos/ai-hedge-fund/hedge_fund/` multi-persona investment
committee voting and absolute Risk Manager veto checks (drawdown, heat, volatility sizing,
conflicting signals, and concentration guards).
"""

from __future__ import annotations

from pathlib import Path
from typing import Literal

import numpy as np
from pydantic import BaseModel, Field

REPO_PATH = Path(__file__).resolve().parents[1] / "external_repos" / "ai-hedge-fund"


class PersonaVote(BaseModel):
    persona: str
    signal: Literal["BUY", "SELL", "HOLD"]
    weight: float
    rationale: str


class CommitteeVerdict(BaseModel):
    symbol: str
    approved: bool
    consensus_action: Literal["BUY", "SELL", "HOLD"]
    consensus_score: float = Field(ge=0.0, le=100.0)
    approved_size_pct: float = Field(ge=0.0, le=100.0)
    veto_reasons: list[str] = Field(default_factory=list)
    persona_votes: list[PersonaVote] = Field(default_factory=list)
    hedge_fund_repo_present: bool = False


class HedgeFundCommittee:
    """Evaluates multi-persona consensus and gives Risk Manager absolute veto power."""

    def __init__(
        self,
        max_drawdown_pct: float = 5.0,
        max_daily_loss_pct: float = 2.0,
        max_portfolio_heat_pct: float = 3.5,
        base_risk_pct: float = 0.5,
    ):
        self.max_drawdown_pct = max_drawdown_pct
        self.max_daily_loss_pct = max_daily_loss_pct
        self.max_portfolio_heat_pct = max_portfolio_heat_pct
        self.base_risk_pct = base_risk_pct
        self.repo_present = REPO_PATH.exists()

    def evaluate(
        self,
        symbol: str,
        candles: list[dict],
        qlib_alpha: float,
        research_dir: str,
        research_conviction: float,
        open_positions_count: int = 0,
        max_open_positions: int = 5,
        current_daily_loss_pct: float = 0.0,
        current_drawdown_pct: float = 0.0,
        current_heat_pct: float = 0.0,
        strategy_weights: dict[str, float] | None = None,
    ) -> CommitteeVerdict:
        weights = strategy_weights or {"trend": 1.0, "mean_rev": 1.0, "quant": 1.0, "macro": 1.0}
        closes = np.array([float(c["close"]) for c in candles[-40:]], dtype=float) if len(candles) >= 20 else np.array([100.0])

        # Persona 1: Trend Following (Stan Druckenmiller / Momentum style)
        sma20 = float(closes[-20:].mean()) if len(closes) >= 20 else float(closes.mean())
        last_c = float(closes[-1])
        trend_sig: Literal["BUY", "SELL", "HOLD"] = (
            "BUY" if last_c > sma20 * 1.0015 else "SELL" if last_c < sma20 * 0.9985 else "HOLD"
        )

        # Persona 2: Mean Reversion / Valuation Margin of Safety (Graham/Buffett inspired)
        deltas = np.diff(closes[-15:]) if len(closes) >= 15 else np.array([0.0])
        gains = np.where(deltas > 0, deltas, 0.0).mean() + 1e-9
        losses = np.where(deltas < 0, -deltas, 0.0).mean() + 1e-9
        rsi = 100.0 - (100.0 / (1.0 + gains / losses))
        mr_sig: Literal["BUY", "SELL", "HOLD"] = "BUY" if rsi < 38 else "SELL" if rsi > 66 else "HOLD"

        # Persona 3: Quantitative Alpha Factor (Renaissance/Qlib persona)
        quant_sig: Literal["BUY", "SELL", "HOLD"] = "BUY" if qlib_alpha > 0.14 else "SELL" if qlib_alpha < -0.14 else "HOLD"

        # Persona 4: Global Macro Specialist (TradingAgents / Macro Desk persona)
        macro_sig: Literal["BUY", "SELL", "HOLD"] = (
            "BUY" if research_dir == "BULLISH" else "SELL" if research_dir == "BEARISH" else "HOLD"
        )

        votes = [
            PersonaVote(persona="TrendMomentum", signal=trend_sig, weight=float(weights.get("trend", 1.0)), rationale=f"Price {'above' if trend_sig=='BUY' else 'below' if trend_sig=='SELL' else 'near'} SMA20"),
            PersonaVote(persona="MeanReversionValue", signal=mr_sig, weight=float(weights.get("mean_rev", 1.0)), rationale=f"RSI(14)={rsi:.1f}"),
            PersonaVote(persona="QuantAlphaFactor", signal=quant_sig, weight=float(weights.get("quant", 1.0)), rationale=f"Qlib Alpha={qlib_alpha:+.2f}"),
            PersonaVote(persona="MacroResearchDesk", signal=macro_sig, weight=float(weights.get("macro", 1.0)), rationale=f"{research_dir} ({research_conviction:.2f})"),
        ]

        score_num = 0.0
        weight_sum = 0.0
        for v in votes:
            val = 1.0 if v.signal == "BUY" else -1.0 if v.signal == "SELL" else 0.0
            score_num += val * v.weight
            weight_sum += v.weight

        net_ratio = score_num / max(1e-6, weight_sum)
        consensus_action: Literal["BUY", "SELL", "HOLD"] = (
            "BUY" if net_ratio >= 0.30 else "SELL" if net_ratio <= -0.30 else "HOLD"
        )
        consensus_score = round(min(98.0, 50.0 + abs(net_ratio) * 48.0), 2)

        # Absolute Risk Manager Veto Gate (from ai-hedge-fund risk/portfolio manager)
        vetoes: list[str] = []
        if current_daily_loss_pct >= self.max_daily_loss_pct:
            vetoes.append(f"Daily loss limit reached ({current_daily_loss_pct:.2f}% >= {self.max_daily_loss_pct:.2f}%)")
        if current_drawdown_pct >= self.max_drawdown_pct:
            vetoes.append(f"Max drawdown breached ({current_drawdown_pct:.2f}% >= {self.max_drawdown_pct:.2f}%)")
        if current_heat_pct >= self.max_portfolio_heat_pct:
            vetoes.append(f"Portfolio heat limit exceeded ({current_heat_pct:.2f}%)")
        if open_positions_count >= max_open_positions and consensus_action != "HOLD":
            vetoes.append(f"Max concurrent positions reached ({open_positions_count}/{max_open_positions})")
        if consensus_action == "BUY" and research_dir == "BEARISH" and research_conviction >= 0.72:
            vetoes.append("Research Desk strong BEARISH veto against BUY consensus")
        if consensus_action == "SELL" and research_dir == "BULLISH" and research_conviction >= 0.72:
            vetoes.append("Research Desk strong BULLISH veto against SELL consensus")

        # Volatility-adjusted position sizing
        ret_std = float(np.std(np.diff(closes) / np.maximum(1e-9, closes[:-1]))) if len(closes) >= 10 else 0.01
        vol_mult = max(0.35, min(1.35, 0.01 / max(0.0025, ret_std)))
        approved = len(vetoes) == 0 and consensus_action != "HOLD"
        size_pct = round(self.base_risk_pct * vol_mult * (0.75 + abs(net_ratio) * 0.65), 3) if approved else 0.0

        return CommitteeVerdict(
            symbol=symbol,
            approved=approved,
            consensus_action="HOLD" if vetoes else consensus_action,
            consensus_score=consensus_score,
            approved_size_pct=min(10.0, size_pct),
            veto_reasons=vetoes,
            persona_votes=votes,
            hedge_fund_repo_present=self.repo_present,
        )
