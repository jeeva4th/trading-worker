"""Macroeconomic & Geopolitical Research Agent (`MacroGeopoliticalAgent`).

Analyzes global central bank stance, inflation trajectory, liquidity shifts, and
geopolitical supply shocks to classify the active market regime (`RISK_ON`,
`RISK_OFF`, `HIGH_VOLATILITY`, `TRANSITIONAL`) and identify benefiting vs.
suffering assets.
"""

from __future__ import annotations

import json
import re
from typing import Any

from python.agents.llm_client import request_structured_json
from python.schemas import (
    AssetSymbol,
    IngestionBatch,
    MacroRegimeOutput,
    MemoryContextSummary,
)

DOVISH_KEYWORDS = (
    "rate cut",
    "surprise cut",
    "emergency cut",
    "dovish",
    "easing",
    "qe",
    "quantitative easing",
    "liquidity injection",
    "pause hike",
    "pivot",
    "rbi cut",
    "fed cut",
)
HAWKISH_KEYWORDS = (
    "rate hike",
    "hawkish",
    "tightening",
    "higher for longer",
    "qt",
    "quantitative tightening",
    "hot inflation",
    "cpi surge",
    "reaccelerating inflation",
)
COOLING_INFLATION_KW = ("cooling inflation", "cpi cool", "cpi beat lower", "disinflation", "ppi drop", "soft cpi")
HOT_INFLATION_KW = ("hot cpi", "inflation surge", "stagflation", "cpi above forecast", "price shock")
GEOPOLITICAL_RISK_KW = (
    "war",
    "sanction",
    "strike",
    "strait of hormuz",
    "blockade",
    "supply shock",
    "pipeline outage",
    "tariff",
    "escalation",
    "geopolitical",
    "opec cut",
    "conflict",
)
RISK_ON_GROWTH_KW = (
    "etf inflow",
    "record inflow",
    "earnings beat",
    "soft landing",
    "gdp beat",
    "treasury yield drop",
    "stimulus",
    "fii inflow",
)


def _match_weight(text: str, keywords: tuple[str, ...]) -> float:
    hits = sum(1 for kw in keywords if re.search(r"\b" + re.escape(kw) + r"\b", text))
    return float(hits)


class MacroGeopoliticalAgent:
    """Classifies global macro regime from preprocessed news and economic calendar events."""

    async def analyze(
        self,
        batch: IngestionBatch,
        tracked_assets: list[AssetSymbol],
        memory_context: MemoryContextSummary | None = None,
        disable_llm: bool = False,
    ) -> tuple[MacroRegimeOutput, list[str]]:
        """Produce a validated `MacroRegimeOutput` plus any non-fatal warnings."""
        warnings: list[str] = []

        if not disable_llm:
            llm_prompt = self._build_llm_prompt(batch, tracked_assets, memory_context)
            llm_out, warn = await request_structured_json(
                system_prompt=(
                    "You are the Macro & Geopolitical Research Agent for an algorithmic multi-asset "
                    "trading system (Gold XAU/USD, Crypto BTC/ETH/SOL/BNB, Indian Equities NIFTY50/BANKNIFTY/SENSEX). "
                    "Classify the macro regime accurately using only the supplied recent articles, calendar events, "
                    "and prior cycle memory. Never invent headlines."
                ),
                user_prompt=llm_prompt,
                schema_cls=MacroRegimeOutput,
                disable_llm=disable_llm,
            )
            if llm_out is not None:
                llm_out.used_llm = True
                return llm_out, warnings
            if warn:
                warnings.append(warn)

        return self._deterministic_regime(batch, tracked_assets, memory_context), warnings

    def _build_llm_prompt(
        self,
        batch: IngestionBatch,
        tracked_assets: list[AssetSymbol],
        memory_context: MemoryContextSummary | None,
    ) -> str:
        top_articles = [
            {
                "title": a.title,
                "category": a.event_category,
                "recency_weight": a.recency_weight,
                "credibility": a.credibility_score,
                "breaking": a.is_breaking_high_impact,
                "matched_assets": a.matched_assets,
                "indirect_macro_links": a.indirect_macro_links,
            }
            for a in batch.articles[:18]
        ]
        cal = [e.model_dump() for e in batch.calendar_events[:10]]
        mem = memory_context.model_dump() if memory_context else {}
        return json.dumps(
            {
                "tracked_assets": tracked_assets,
                "articles": top_articles,
                "calendar_events": cal,
                "memory_context": mem,
            },
            ensure_ascii=True,
        )

    def _deterministic_regime(
        self,
        batch: IngestionBatch,
        tracked_assets: list[AssetSymbol],
        memory_context: MemoryContextSummary | None,
    ) -> MacroRegimeOutput:
        dovish_score = 0.0
        hawkish_score = 0.0
        cooling_inf = 0.0
        hot_inf = 0.0
        geo_risk = 0.0
        growth_risk_on = 0.0
        high_impact_count = 0
        drivers: list[str] = []

        for article in batch.articles:
            weight = max(0.15, article.recency_weight * article.credibility_score)
            text = f"{article.title} {article.summary}".lower()

            d = _match_weight(text, DOVISH_KEYWORDS)
            h = _match_weight(text, HAWKISH_KEYWORDS)
            c = _match_weight(text, COOLING_INFLATION_KW)
            hot = _match_weight(text, HOT_INFLATION_KW)
            g = _match_weight(text, GEOPOLITICAL_RISK_KW)
            ro = _match_weight(text, RISK_ON_GROWTH_KW)

            dovish_score += d * weight
            hawkish_score += h * weight
            cooling_inf += c * weight
            hot_inf += hot * weight
            geo_risk += g * weight
            growth_risk_on += ro * weight

            if article.is_breaking_high_impact:
                high_impact_count += 1
            if (d + h + g + ro) > 0 and len(drivers) < 5:
                drivers.append(f"[{article.event_category}] {article.title[:110]}")

        for event in batch.calendar_events:
            w = max(0.2, event.recency_weight)
            if event.surprise_direction == "DOVISH":
                dovish_score += 1.5 * w
            elif event.surprise_direction == "HAWKISH":
                hawkish_score += 1.5 * w
            elif event.surprise_direction == "BEAT":
                growth_risk_on += 1.2 * w
            elif event.surprise_direction == "MISS":
                geo_risk += 0.8 * w
            if len(drivers) < 6:
                drivers.append(f"[CAL:{event.impact}] {event.title} ({event.surprise_direction})")

        # Stance & inflation trajectory
        stance_diff = dovish_score - hawkish_score
        if stance_diff >= 0.75:
            cb_stance = "DOVISH"
        elif stance_diff <= -0.75:
            cb_stance = "HAWKISH"
        elif dovish_score > 0.3 and hawkish_score > 0.3:
            cb_stance = "MIXED"
        else:
            cb_stance = "NEUTRAL"

        if hot_inf > cooling_inf + 0.5:
            inflation_traj = "REACCELERATING"
        elif cooling_inf > hot_inf + 0.5:
            inflation_traj = "COOLING"
        elif hot_inf > 0.2 and cooling_inf > 0.2:
            inflation_traj = "STICKY"
        else:
            inflation_traj = "UNCERTAIN"

        geopolitical_score = round(min(1.0, geo_risk / 2.2), 3)

        # Regime classification
        if geopolitical_score >= 0.55 and hawkish_score >= 0.4:
            regime = "HIGH_VOLATILITY"
        elif geopolitical_score >= 0.65 or (hawkish_score > dovish_score + 0.9 and growth_risk_on < 0.8):
            regime = "RISK_OFF"
        elif high_impact_count >= 2 and abs(stance_diff) < 0.8:
            regime = "HIGH_VOLATILITY"
        elif (dovish_score + growth_risk_on) > (hawkish_score + geo_risk * 0.6) and (
            dovish_score > 0.5 or growth_risk_on > 0.5
        ):
            regime = "RISK_ON"
        else:
            regime = "TRANSITIONAL"

        benefiting: list[str] = []
        suffering: list[str] = []
        for sym in tracked_assets:
            if sym == "XAU/USD":
                if regime in {"RISK_OFF", "HIGH_VOLATILITY"} or cb_stance == "DOVISH" or geopolitical_score >= 0.45:
                    benefiting.append(sym)
                elif cb_stance == "HAWKISH" and geopolitical_score < 0.25:
                    suffering.append(sym)
            elif sym in {"BTC/USDT", "ETH/USDT", "SOL/USDT", "BNB/USDT"}:
                if regime == "RISK_ON" or cb_stance == "DOVISH":
                    benefiting.append(sym)
                elif regime == "RISK_OFF" or cb_stance == "HAWKISH":
                    suffering.append(sym)
            elif sym in {"NIFTY50", "BANKNIFTY", "SENSEX"}:
                if regime == "RISK_ON" or (cb_stance == "DOVISH" and geopolitical_score < 0.4):
                    benefiting.append(sym)
                elif regime == "RISK_OFF" or geopolitical_score >= 0.55:
                    suffering.append(sym)

        signal_energy = dovish_score + hawkish_score + geo_risk + growth_risk_on
        confidence = round(min(0.94, max(0.35, 0.38 + signal_energy * 0.14)), 3)

        prev_regime_note = ""
        if memory_context and memory_context.recent_regimes:
            prev_regime_note = f" Prior regime was {memory_context.recent_regimes[-1]}."

        if not drivers:
            drivers = ["Low-impact macro baseline across tracked RSS/GDELT feeds"]

        summary = (
            f"Macro regime classified as {regime} (confidence {confidence:.2f}): "
            f"central banks {cb_stance}, inflation {inflation_traj}, "
            f"geopolitical risk {geopolitical_score:.2f}.{prev_regime_note}"
        )

        return MacroRegimeOutput(
            regime=regime,
            confidence=confidence,
            central_bank_stance=cb_stance,
            inflation_trajectory=inflation_traj,
            geopolitical_risk_score=geopolitical_score,
            benefiting_assets=benefiting,
            suffering_assets=suffering,
            key_drivers=drivers,
            used_llm=False,
            summary=summary,
        )
