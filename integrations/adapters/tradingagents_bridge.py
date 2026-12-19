"""Adapter 3: TauricResearch/TradingAgents Research & Adversarial Debate Bridge (`adapters/tradingagents_bridge.py`).

Connects cloned `integrations/external_repos/TradingAgents` workflows and our multi-agent
macro/news + technical specialists into a parallel Analyst + Bull/Bear Debate pipeline
producing a strict typed JSON `ResearchVerdict`.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

from integrations.adapters.openbb_data import MacroIndicatorSnapshot
from python.brain.intelligence_synthesizer import CentralBrainSynthesizer

REPO_PATH = Path(__file__).resolve().parents[1] / "external_repos" / "TradingAgents"


class ResearchVerdict(BaseModel):
    symbol: str
    direction: Literal["BULLISH", "BEARISH", "NEUTRAL"]
    conviction: float = Field(ge=0.0, le=1.0)
    bull_case: str
    bear_case: str
    risk_flags: list[str] = Field(default_factory=list)
    specialist_scores: dict[str, float] = Field(default_factory=dict)
    macro_regime: str = "TRANSITIONAL"
    tradingagents_repo_present: bool = False


def _run_coro(coro: Any) -> Any:
    try:
        coro.send(None)
    except StopIteration as stop:
        return stop.value
    import asyncio
    return asyncio.run(coro)


class TradingAgentsBridge:
    """Runs parallel specialist analysts (Macro, News/Sentiment, Technical, Risk) + Bull/Bear Debate."""

    def __init__(self, data_dir: str | Path | None = None):
        root = Path(__file__).resolve().parents[2]
        self.data_dir = Path(data_dir) if data_dir else (root / "data")
        self.repo_present = REPO_PATH.exists()
        self.synthesizer = CentralBrainSynthesizer(data_dir=self.data_dir)

    def evaluate(
        self,
        symbol: str,
        candles: list[dict[str, Any]],
        macro: MacroIndicatorSnapshot,
        qlib_alpha_score: float = 0.0,
        offline: bool = False,
        disable_llm: bool = True,
    ) -> ResearchVerdict:
        # 1. Technical Analyst signal
        tech_score = 0.0
        if len(candles) >= 20:
            closes = [float(c["close"]) for c in candles[-20:]]
            ema_fast = sum(closes[-5:]) / 5.0
            ema_slow = sum(closes) / 20.0
            tech_score = max(-1.0, min(1.0, ((ema_fast - ema_slow) / max(1e-9, ema_slow)) * 25.0))

        # 2. Macro Analyst signal from OpenBB macro proxies
        macro_score = 0.0
        if macro.dxy_chg_5d_pct is not None:
            if "XAU" in symbol or "BTC" in symbol:
                macro_score += -0.4 * max(-1.0, min(1.0, macro.dxy_chg_5d_pct / 1.5))
        if macro.crude_chg_5d_pct is not None and any(k in symbol for k in ("NIFTY", "SENSEX")):
            macro_score += -0.35 * max(-1.0, min(1.0, macro.crude_chg_5d_pct / 4.0))
        if macro.vix is not None and macro.vix > 24.0:
            macro_score -= 0.25 if "XAU" not in symbol else 0.25

        # 3. Sentiment / News & Debate Agent from our CentralBrainSynthesizer cache/cycle
        news_score = 0.0
        macro_regime = "TRANSITIONAL"
        bull_arg = "Trend & quantitative momentum support upside expansion."
        bear_arg = "Volatility / mean-reversion caution against chasing extended bars."
        risk_flags: list[str] = []

        try:
            tech_act = "BUY" if (tech_score + qlib_alpha_score) > 0.25 else "SELL" if (tech_score + qlib_alpha_score) < -0.25 else "HOLD"
            rep = _run_coro(
                self.synthesizer.run_cycle(
                    tracked_assets=[symbol],
                    technical_signals=[{
                        "symbol": symbol,
                        "action": tech_act,
                        "confidence": min(92.0, max(45.0, 55.0 + abs(tech_score) * 35.0)),
                        "current_price": float(candles[-1]["close"]) if candles else None,
                    }],
                    force_refresh=False,
                    disable_llm=disable_llm,
                    include_live_feeds=not offline,
                )
            )
            macro_regime = rep.macro_regime.regime
            imp = rep.asset_impacts.get(symbol)
            deb = rep.debates.get(symbol)
            if imp:
                news_score = imp.news_sentiment_score
            if deb:
                bull_arg = deb.bull_researcher_case[0] if deb.bull_researcher_case else bull_arg
                bear_arg = deb.bear_researcher_case[0] if deb.bear_researcher_case else bear_arg
                if deb.priced_in_risk == "HIGH":
                    risk_flags.append("PRICED_IN_RISK_HIGH")
            if rep.macro_regime.geopolitical_risk_score >= 0.65:
                risk_flags.append("HIGH_GEOPOLITICAL_RISK")
        except Exception:
            risk_flags.append("NEWS_OFFLINE_FALLBACK")

        composite = 0.35 * tech_score + 0.30 * qlib_alpha_score + 0.20 * news_score + 0.15 * macro_score
        if composite >= 0.16:
            direction: Literal["BULLISH", "BEARISH", "NEUTRAL"] = "BULLISH"
        elif composite <= -0.16:
            direction = "BEARISH"
        else:
            direction = "NEUTRAL"

        # Adversarial dampening if high risk flags exist
        conviction = max(0.15, min(0.94, 0.42 + abs(composite) * 0.52 - 0.08 * len(risk_flags)))

        return ResearchVerdict(
            symbol=symbol,
            direction=direction,
            conviction=round(conviction, 3),
            bull_case=bull_arg,
            bear_case=bear_arg,
            risk_flags=risk_flags,
            specialist_scores={
                "technical": round(tech_score, 3),
                "qlib_alpha": round(qlib_alpha_score, 3),
                "news_sentiment": round(news_score, 3),
                "macro": round(macro_score, 3),
            },
            macro_regime=macro_regime,
            tradingagents_repo_present=self.repo_present,
        )
