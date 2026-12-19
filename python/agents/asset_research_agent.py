"""Asset-Impact & Sentiment Research Agent (`AssetImpactResearchAgent`).

Combines asset-specific news catalysts and indirect macro correlations with
the `MacroRegimeOutput` to produce per-asset directional forecasts, conviction
scores (`0.0..1.0`), and expected impact horizons (`SCALP_INTRADAY`, `SWING_DAYS`,
`MACRO_WEEKS`).
"""

from __future__ import annotations

import json
import re
from typing import Any

from python.agents.llm_client import request_structured_json
from python.schemas import (
    AssetImpactOutput,
    AssetSymbol,
    IngestionBatch,
    MacroRegimeOutput,
    MemoryContextSummary,
    NewsArticle,
)

BULLISH_LEXICON: dict[str, float] = {
    "rate cut": 0.72,
    "surprise cut": 0.90,
    "dovish": 0.60,
    "etf inflow": 0.78,
    "record inflow": 0.80,
    "earnings beat": 0.82,
    "beat estimates": 0.76,
    "guidance raised": 0.75,
    "rally": 0.55,
    "breakout": 0.50,
    "upgrade": 0.55,
    "safe haven demand": 0.72,
    "safe-haven bid": 0.72,
    "central bank buying": 0.68,
    "fii inflow": 0.65,
    "easing": 0.58,
    "cooling inflation": 0.60,
    "soft cpi": 0.58,
}

BEARISH_LEXICON: dict[str, float] = {
    "rate hike": -0.78,
    "hawkish": -0.62,
    "hot cpi": -0.65,
    "earnings miss": -0.80,
    "guidance cut": -0.75,
    "downgrade": -0.58,
    "outflow": -0.68,
    "hack": -0.82,
    "exploit": -0.80,
    "ban": -0.70,
    "sec lawsuit": -0.72,
    "liquidation": -0.65,
    "slump": -0.55,
    "fii outflow": -0.66,
    "import cost surge": -0.62,
}


def _score_article_text(text: str) -> float:
    low = text.lower()
    score = 0.0
    for term, weight in BULLISH_LEXICON.items():
        if re.search(r"\b" + re.escape(term) + r"\b", low):
            score += weight
    for term, weight in BEARISH_LEXICON.items():
        if re.search(r"\b" + re.escape(term) + r"\b", low):
            score += weight
    return max(-1.0, min(1.0, score))


class AssetImpactResearchAgent:
    """Evaluates each tracked asset against breaking news, indirect macro flows, and macro regime."""

    async def evaluate_all(
        self,
        batch: IngestionBatch,
        macro_regime: MacroRegimeOutput,
        tracked_assets: list[AssetSymbol],
        memory_context: MemoryContextSummary | None = None,
        disable_llm: bool = False,
    ) -> tuple[list[AssetImpactOutput], list[str]]:
        warnings: list[str] = []
        outputs: list[AssetImpactOutput] = []

        for symbol in tracked_assets:
            out, warn = await self.evaluate_asset(
                symbol=symbol,
                batch=batch,
                macro_regime=macro_regime,
                memory_context=memory_context,
                disable_llm=disable_llm,
            )
            outputs.append(out)
            if warn:
                warnings.append(f"{symbol}: {warn}")

        return outputs, warnings

    async def evaluate_asset(
        self,
        symbol: AssetSymbol,
        batch: IngestionBatch,
        macro_regime: MacroRegimeOutput,
        memory_context: MemoryContextSummary | None = None,
        disable_llm: bool = False,
    ) -> tuple[AssetImpactOutput, str | None]:
        relevant_articles = [
            a
            for a in batch.articles
            if symbol in a.matched_assets
            or any(symbol in link for link in a.indirect_macro_links)
            or any(tag in a.event_category for tag in ("CENTRAL_BANK", "INFLATION", "GEOPOLITIC", "COMMODITY", "GROWTH"))
        ]
        relevant_articles.sort(key=lambda a: (a.recency_weight * a.credibility_score), reverse=True)

        if not disable_llm and relevant_articles:
            prompt = json.dumps(
                {
                    "symbol": symbol,
                    "macro_regime": macro_regime.model_dump(),
                    "relevant_articles": [a.model_dump() for a in relevant_articles[:10]],
                    "calendar_events": [
                        e.model_dump() for e in batch.calendar_events if symbol in e.affected_assets
                    ][:6],
                    "memory_accuracy_pct": memory_context.directional_accuracy_pct if memory_context else None,
                },
                ensure_ascii=True,
            )
            llm_out, warn = await request_structured_json(
                system_prompt=(
                    f"You are the Asset-Impact & Sentiment Research Agent analyzing {symbol}. "
                    "Synthesize asset catalysts, indirect macro linkages, and the macro regime into a strict "
                    "AssetImpactOutput JSON object. Set time_horizon to SCALP_INTRADAY for earnings/intraday "
                    "shocks, SWING_DAYS for multi-day catalysts, or MACRO_WEEKS for policy shifts."
                ),
                user_prompt=prompt,
                schema_cls=AssetImpactOutput,
                disable_llm=disable_llm,
            )
            if llm_out is not None:
                llm_out.symbol = symbol
                llm_out.used_llm = True
                return llm_out, None
            return self._deterministic_asset_impact(symbol, batch, macro_regime, relevant_articles), warn

        return self._deterministic_asset_impact(symbol, batch, macro_regime, relevant_articles), None

    def _deterministic_asset_impact(
        self,
        symbol: AssetSymbol,
        batch: IngestionBatch,
        macro_regime: MacroRegimeOutput,
        relevant_articles: list[NewsArticle],
    ) -> AssetImpactOutput:
        weighted_sum = 0.0
        weight_total = 0.0
        catalysts: list[str] = []
        indirect_links: list[str] = []
        has_intraday_shock = False
        has_macro_policy = False

        for article in relevant_articles[:12]:
            direct_hit = symbol in article.matched_assets
            text = f"{article.title} {article.summary}"
            base_sent = _score_article_text(text)
            if abs(base_sent) < 0.05:
                base_sent = article.sentiment_hint

            # Apply indirect macro correlation modifiers for supply shocks / rate decisions
            low = text.lower()
            if article.indirect_macro_links or "safe haven" in low or "safe-haven" in low:
                if symbol == "XAU/USD" and any(
                    k in low for k in ("war", "strait of hormuz", "supply shock", "oil", "tariff", "rate cut", "safe haven", "safe-haven")
                ):
                    base_sent = max(base_sent, 0.72)
                elif symbol in {"NIFTY50", "BANKNIFTY", "SENSEX"} and any(k in low for k in ("oil", "supply shock", "strait of hormuz", "crude")):
                    # India imports >85% crude; oil shocks pressure Indian benchmarks unless offset by domestic easing
                    base_sent = min(base_sent, -0.58)
                elif symbol in {"BTC/USDT", "ETH/USDT", "SOL/USDT", "BNB/USDT"} and any(k in low for k in ("supply shock", "war", "escalation")) and "rate cut" not in low:
                    base_sent = min(base_sent, -0.45)

            multiplier = 1.25 if direct_hit else 0.85
            if article.is_breaking_high_impact:
                multiplier *= 1.2
            w = max(0.15, article.recency_weight * article.credibility_score * multiplier)
            weighted_sum += base_sent * w
            weight_total += w

            if abs(base_sent) >= 0.25 and len(catalysts) < 4:
                catalysts.append(article.title[:120])
            for link in article.indirect_macro_links:
                if link not in indirect_links:
                    indirect_links.append(link)

            if "earnings" in low or "beat" in low or article.event_category in {"EARNINGS", "CRYPTO_FLOW"}:
                has_intraday_shock = True
            if any(tag in article.event_category for tag in ("CENTRAL_BANK", "INFLATION", "GEOPOLITIC", "COMMODITY")):
                has_macro_policy = True

        # Factor calendar events affecting this asset
        for ev in batch.calendar_events:
            if symbol not in ev.affected_assets:
                continue
            ev_score = 0.0
            if ev.surprise_direction == "DOVISH":
                ev_score = 0.65
            elif ev.surprise_direction == "HAWKISH":
                ev_score = 0.20 if symbol == "XAU/USD" else -0.65
            elif ev.surprise_direction == "BEAT":
                ev_score = 0.55 if symbol in {"NIFTY50", "BANKNIFTY", "SENSEX", "BTC/USDT"} else 0.15
            elif ev.surprise_direction == "MISS":
                ev_score = -0.50 if symbol != "XAU/USD" else 0.45
            if abs(ev_score) > 0:
                weighted_sum += ev_score * ev.recency_weight
                weight_total += ev.recency_weight
                if len(catalysts) < 4:
                    catalysts.append(f"{ev.title} ({ev.surprise_direction})")

        # Blend macro regime bias
        regime_bias = 0.0
        if symbol in macro_regime.benefiting_assets:
            regime_bias = 0.38 * macro_regime.confidence
        elif symbol in macro_regime.suffering_assets:
            regime_bias = -0.38 * macro_regime.confidence

        raw_score = (weighted_sum / weight_total) if weight_total > 0 else 0.0
        blended_score = max(-1.0, min(1.0, raw_score * 0.72 + regime_bias * 0.55))

        if blended_score >= 0.18:
            direction = "BULLISH"
        elif blended_score <= -0.18:
            direction = "BEARISH"
        else:
            direction = "NEUTRAL"

        conviction = round(min(0.95, max(0.20, abs(blended_score) * 0.95 + (0.12 if catalysts else 0.0))), 3)

        if symbol in macro_regime.benefiting_assets and direction == "BULLISH":
            alignment = "ALIGNED"
        elif symbol in macro_regime.suffering_assets and direction == "BEARISH":
            alignment = "ALIGNED"
        elif (symbol in macro_regime.suffering_assets and direction == "BULLISH") or (
            symbol in macro_regime.benefiting_assets and direction == "BEARISH"
        ):
            alignment = "HEADWIND"
        else:
            alignment = "NEUTRAL"

        if has_intraday_shock and not has_macro_policy:
            horizon = "SCALP_INTRADAY"
        elif has_macro_policy and abs(blended_score) >= 0.45:
            horizon = "MACRO_WEEKS"
        else:
            horizon = "SWING_DAYS"

        if not catalysts:
            catalysts = [f"Macro regime {macro_regime.regime} ({macro_regime.central_bank_stance} central bank stance)"]

        rationale = (
            f"{symbol} rated {direction} (conviction {conviction:.2f}, horizon {horizon}) "
            f"under {macro_regime.regime} regime with {alignment} macro backdrop. "
            f"Top catalyst: {catalysts[0]}."
        )

        return AssetImpactOutput(
            symbol=symbol,
            direction=direction,
            conviction=conviction,
            time_horizon=horizon,
            catalysts=catalysts,
            indirect_macro_links=indirect_links,
            news_sentiment_score=round(blended_score, 3),
            macro_alignment=alignment,
            used_llm=False,
            rationale=rationale,
        )
