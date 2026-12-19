"""Adversarial Bull vs. Bear Debate Agent (`BullBearDebateAgent`).

Stress-tests asset directional signals before they reach the central brain:
  - Bull Researcher argues upside catalysts, liquidity tailwinds, and follow-through.
  - Bear Researcher argues priced-in risk, macro headwinds, or counter-trend fragility.
  - Synthesizes an adjusted conviction score to prevent single-headline overreaction.
"""

from __future__ import annotations

import json

from python.agents.llm_client import request_structured_json
from python.schemas import (
    AssetImpactOutput,
    DebateCritiqueOutput,
    IngestionBatch,
    MacroRegimeOutput,
    MemoryContextSummary,
)


class BullBearDebateAgent:
    """Runs fast structured adversarial critique on directional asset signals."""

    async def critique_all(
        self,
        impacts: list[AssetImpactOutput],
        macro_regime: MacroRegimeOutput,
        batch: IngestionBatch,
        memory_context: MemoryContextSummary | None = None,
        disable_llm: bool = False,
        min_conviction_for_llm: float = 0.50,
    ) -> tuple[list[DebateCritiqueOutput], list[str]]:
        warnings: list[str] = []
        debates: list[DebateCritiqueOutput] = []

        for impact in impacts:
            use_llm_for_asset = (
                not disable_llm
                and impact.direction != "NEUTRAL"
                and impact.conviction >= min_conviction_for_llm
            )
            critique, warn = await self.critique_asset(
                impact=impact,
                macro_regime=macro_regime,
                batch=batch,
                memory_context=memory_context,
                disable_llm=not use_llm_for_asset,
            )
            debates.append(critique)
            if warn:
                warnings.append(f"debate:{impact.symbol}: {warn}")

        return debates, warnings

    async def critique_asset(
        self,
        impact: AssetImpactOutput,
        macro_regime: MacroRegimeOutput,
        batch: IngestionBatch,
        memory_context: MemoryContextSummary | None = None,
        disable_llm: bool = False,
    ) -> tuple[DebateCritiqueOutput, str | None]:
        if not disable_llm and impact.direction != "NEUTRAL":
            prompt = json.dumps(
                {
                    "asset_impact": impact.model_dump(),
                    "macro_regime": macro_regime.model_dump(),
                    "article_count": len(batch.articles),
                    "breaking_count": batch.stats.high_impact_breaking_count,
                    "memory_accuracy_pct": memory_context.directional_accuracy_pct if memory_context else None,
                },
                ensure_ascii=True,
            )
            llm_out, warn = await request_structured_json(
                system_prompt=(
                    f"You are the Adversarial Bull vs Bear Debate Moderator for {impact.symbol}. "
                    "Construct both the strongest Bull Researcher argument and strongest Bear Researcher "
                    "counter-argument (checking if news is already priced in or opposed by macro headwinds), "
                    "then output a calibrated DebateCritiqueOutput JSON object."
                ),
                user_prompt=prompt,
                schema_cls=DebateCritiqueOutput,
                disable_llm=disable_llm,
            )
            if llm_out is not None:
                llm_out.symbol = impact.symbol
                llm_out.initial_direction = impact.direction
                llm_out.initial_conviction = impact.conviction
                llm_out.conviction_delta = round(llm_out.adjusted_conviction - impact.conviction, 3)
                llm_out.used_llm = True
                return llm_out, None
            return self._deterministic_debate(impact, macro_regime, memory_context), warn

        return self._deterministic_debate(impact, macro_regime, memory_context), None

    def _deterministic_debate(
        self,
        impact: AssetImpactOutput,
        macro_regime: MacroRegimeOutput,
        memory_context: MemoryContextSummary | None,
    ) -> DebateCritiqueOutput:
        catalyst_summary = "; ".join(impact.catalysts[:2]) if impact.catalysts else "baseline macro flow"
        bull_score = 0.50
        bear_score = 0.50

        if impact.direction == "BULLISH":
            bull_score = min(0.95, 0.45 + impact.conviction * 0.48)
            headwind_penalty = 0.16 if impact.macro_alignment == "HEADWIND" else 0.0
            vol_penalty = 0.08 if macro_regime.regime == "HIGH_VOLATILITY" else 0.0
            single_source_penalty = 0.12 if len(impact.catalysts) <= 1 else 0.0
            bear_score = min(0.92, 0.34 + headwind_penalty + vol_penalty + single_source_penalty)
        elif impact.direction == "BEARISH":
            bear_score = min(0.95, 0.45 + impact.conviction * 0.48)
            tailwind_counter = 0.16 if impact.macro_alignment == "HEADWIND" else 0.0
            single_source_penalty = 0.12 if len(impact.catalysts) <= 1 else 0.0
            bull_score = min(0.92, 0.34 + tailwind_counter + single_source_penalty)

        # Memory calibration: if historical predictions had low accuracy (<45%), dampen extreme conviction
        memory_damp = 0.0
        if (
            memory_context
            and memory_context.resolved_predictions >= 5
            and memory_context.directional_accuracy_pct is not None
        ):
            if memory_context.directional_accuracy_pct < 45.0:
                memory_damp = 0.08

        net_edge = abs(bull_score - bear_score)
        if impact.direction == "NEUTRAL":
            adjusted_direction = "NEUTRAL"
            adjusted_conviction = round(min(0.45, impact.conviction * 0.85), 3)
            priced_in_risk = "MODERATE"
        else:
            # Penalize headwinds and single-catalyst hype
            penalty = 0.0
            if impact.macro_alignment == "HEADWIND":
                penalty += 0.14
            if len(impact.catalysts) <= 1:
                penalty += 0.07
            if macro_regime.regime == "HIGH_VOLATILITY" and impact.symbol != "XAU/USD":
                penalty += 0.06
            penalty += memory_damp

            raw_adj = impact.conviction * (0.72 + net_edge * 0.45) - penalty
            adjusted_conviction = round(max(0.15, min(0.93, raw_adj)), 3)

            if adjusted_conviction < 0.26:
                adjusted_direction = "NEUTRAL"
                priced_in_risk = "HIGH"
            else:
                adjusted_direction = impact.direction
                if penalty >= 0.16:
                    priced_in_risk = "HIGH"
                elif penalty >= 0.07:
                    priced_in_risk = "MODERATE"
                else:
                    priced_in_risk = "LOW"

        bull_cases = [
            f"Supported by catalyst: {catalyst_summary}",
            f"Macro backdrop ({macro_regime.regime}, central bank stance {macro_regime.central_bank_stance})",
        ]
        bear_cases = [
            f"Macro alignment is {impact.macro_alignment} with geopolitical risk {macro_regime.geopolitical_risk_score:.2f}",
            f"Single-headline exhaustion & priced-in risk rated {priced_in_risk}",
        ]
        delta = round(adjusted_conviction - impact.conviction, 3)
        synthesis = (
            f"Adversarial review kept {impact.symbol} at {adjusted_direction} "
            f"(conviction {impact.conviction:.2f} -> {adjusted_conviction:.2f}, delta {delta:+.2f}; "
            f"priced-in risk {priced_in_risk})."
        )

        return DebateCritiqueOutput(
            symbol=impact.symbol,
            initial_direction=impact.direction,
            initial_conviction=impact.conviction,
            bull_researcher_case=bull_cases,
            bear_researcher_case=bear_cases,
            bull_score=round(bull_score, 3),
            bear_score=round(bear_score, 3),
            priced_in_risk=priced_in_risk,
            adjusted_direction=adjusted_direction,
            adjusted_conviction=adjusted_conviction,
            conviction_delta=delta,
            used_llm=False,
            synthesis=synthesis,
        )
