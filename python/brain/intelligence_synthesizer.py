"""Central Brain Intelligence Synthesizer & Persistent Memory (`brain/intelligence_synthesizer.py`).

Aggregates outputs from:
  1. News & Economic Ingestion Pipeline (`ingestion.fetchers`)
  2. Macro & Geopolitical Research Agent (`agents.macro_agent`)
  3. Asset-Impact & Sentiment Research Agent (`agents.asset_research_agent`)
  4. Adversarial Bull vs. Bear Debate Agent (`agents.debate_agent`)

Produces a strictly validated `MarketIntelligenceReport` Pydantic JSON schema,
fuses macro intelligence with existing technical signals, persists cross-cycle
memory + prediction accuracy outcomes, honors `SHADOW_MODE=true`, supports
interval batching + fast breaking-event overrides, and degrades gracefully to
technical-only mode on any API/LLM failure.
"""

from __future__ import annotations

import json
import os
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from python.agents.asset_research_agent import AssetImpactResearchAgent
from python.agents.debate_agent import BullBearDebateAgent
from python.agents.macro_agent import MacroGeopoliticalAgent
from python.ingestion.fetchers import DEFAULT_TRACKED_ASSETS, NewsEconomicIngestionPipeline
from python.schemas import (
    AssetImpactOutput,
    AssetSymbol,
    DebateCritiqueOutput,
    FusedBrainSignal,
    IngestionStats,
    MacroRegimeOutput,
    MarketIntelligenceReport,
    MemoryContextSummary,
    MemoryPredictionRecord,
    TechnicalSignalInput,
)


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


class ShadowMemoryStore:
    """Persists recent macro regimes, catalysts, and resolves directional prediction outcomes."""

    def __init__(self, data_dir: str | Path | None = None):
        default_dir = Path(os.getenv("DATA_DIR") or Path(__file__).resolve().parents[2] / "data")
        self.data_dir = Path(data_dir) if data_dir else default_dir
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.memory_path = self.data_dir / "macro_intel_memory.json"
        self.shadow_log_path = self.data_dir / "macro_shadow_log.jsonl"
        self.cache_report_path = self.data_dir / "macro_intel_latest.json"

    def _load_state(self) -> dict[str, Any]:
        if not self.memory_path.exists():
            return {"recent_regimes": [], "recent_catalysts": [], "predictions": []}
        try:
            data = json.loads(self.memory_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                data.setdefault("recent_regimes", [])
                data.setdefault("recent_catalysts", [])
                data.setdefault("predictions", [])
                return data
        except Exception:
            pass
        return {"recent_regimes": [], "recent_catalysts": [], "predictions": []}

    def _save_state(self, state: dict[str, Any]) -> None:
        state["recent_regimes"] = state["recent_regimes"][-25:]
        state["recent_catalysts"] = state["recent_catalysts"][-40:]
        state["predictions"] = state["predictions"][-120:]
        self.memory_path.write_text(json.dumps(state, indent=2), encoding="utf-8")

    def resolve_with_prices(self, current_prices: dict[str, float]) -> MemoryContextSummary:
        """Evaluate previously logged unresolved predictions against latest observed prices."""
        state = self._load_state()
        updated = False

        for rec in state["predictions"]:
            if rec.get("resolved") or rec.get("outcome") != "PENDING":
                continue
            sym = rec.get("symbol")
            entry = rec.get("entry_price")
            latest = current_prices.get(sym) if sym else None
            if entry is None or latest is None or float(entry) <= 0:
                continue
            pct_move = ((float(latest) - float(entry)) / float(entry)) * 100.0
            direction = rec.get("predicted_direction")
            if abs(pct_move) < 0.25:
                continue
            if direction == "BULLISH":
                rec["outcome"] = "CORRECT" if pct_move > 0 else "INCORRECT"
            elif direction == "BEARISH":
                rec["outcome"] = "CORRECT" if pct_move < 0 else "INCORRECT"
            else:
                rec["outcome"] = "FLAT"
            rec["actual_return_pct"] = round(pct_move, 3)
            rec["resolved"] = True
            updated = True

        if updated:
            self._save_state(state)

        return self.summarize_state(state)

    def summarize_state(self, state: dict[str, Any] | None = None) -> MemoryContextSummary:
        st = state if state is not None else self._load_state()
        preds: list[MemoryPredictionRecord] = []
        for raw_p in st.get("predictions", []):
            try:
                preds.append(MemoryPredictionRecord.model_validate(raw_p))
            except Exception:
                continue
        resolved = [p for p in preds if p.resolved and p.outcome in {"CORRECT", "INCORRECT"}]
        hits = sum(1 for p in resolved if p.outcome == "CORRECT")
        acc_pct = round((hits / len(resolved)) * 100.0, 2) if resolved else None
        regimes = st.get("recent_regimes", [])
        note = (
            f"Tracked {len(preds)} calls ({len(resolved)} resolved, {acc_pct:.1f}% directional accuracy)."
            if acc_pct is not None
            else f"Warming up memory ({len(preds)} logged calls, {len(resolved)} resolved)."
        )
        return MemoryContextSummary(
            total_predictions=len(preds),
            resolved_predictions=len(resolved),
            directional_accuracy_pct=acc_pct,
            recent_regimes=regimes[-10:],
            recent_catalysts=st.get("recent_catalysts", [])[-12:],
            calibration_note=note,
        )

    def record_report(
        self,
        report: MarketIntelligenceReport,
        current_prices: dict[str, float],
    ) -> MemoryContextSummary:
        """Persist new regime, catalysts, directional calls, and shadow audit trace."""
        state = self._load_state()
        state["recent_regimes"].append(report.macro_regime.regime)
        for drv in report.macro_regime.key_drivers[:4]:
            if drv not in state["recent_catalysts"]:
                state["recent_catalysts"].append(drv)

        now_iso = report.generated_at_utc
        for sym, debate in report.debates.items():
            if debate.adjusted_direction == "NEUTRAL" or debate.adjusted_conviction < 0.35:
                continue
            impact = report.asset_impacts.get(sym)
            horizon = impact.time_horizon if impact else "SWING_DAYS"
            catalysts = impact.catalysts[:3] if impact else []
            rec = MemoryPredictionRecord(
                prediction_id=uuid.uuid4().hex[:12],
                timestamp_utc=now_iso,
                symbol=sym,
                regime=report.macro_regime.regime,
                predicted_direction=debate.adjusted_direction,
                conviction=debate.adjusted_conviction,
                time_horizon=horizon,
                entry_price=current_prices.get(sym),
                catalysts=catalysts,
                resolved=False,
                outcome="PENDING",
            )
            state["predictions"].append(rec.model_dump())

        self._save_state(state)
        self.cache_report_path.write_text(report.model_dump_json(indent=2), encoding="utf-8")

        if report.shadow_mode:
            shadow_entry = {
                "timestamp_utc": report.generated_at_utc,
                "report_id": report.report_id,
                "event_driven_triggered": report.event_driven_triggered,
                "macro_regime": report.macro_regime.regime,
                "fused_signals": {k: v.model_dump() for k, v in report.fused_signals.items()},
            }
            with self.shadow_log_path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(shadow_entry, ensure_ascii=True) + "\n")

        return self.summarize_state(state)

    def load_fresh_cached_report(self, max_age_minutes: int) -> MarketIntelligenceReport | None:
        if not self.cache_report_path.exists():
            return None
        try:
            raw = json.loads(self.cache_report_path.read_text(encoding="utf-8"))
            report = MarketIntelligenceReport.model_validate(raw)
            generated_dt = datetime.fromisoformat(report.generated_at_utc.replace("Z", "+00:00"))
            age = datetime.now(timezone.utc) - generated_dt
            if age <= timedelta(minutes=max_age_minutes):
                return report
        except Exception:
            return None
        return None


def fuse_technical_and_macro(
    tech: TechnicalSignalInput,
    impact: AssetImpactOutput | None,
    debate: DebateCritiqueOutput | None,
    macro_regime: MacroRegimeOutput,
    macro_weight: float,
    shadow_mode: bool,
) -> FusedBrainSignal:
    """Fuse technical signal + macro/debate intelligence using configurable weight."""
    tech_action = tech.action
    tech_conf = float(tech.confidence)

    if debate is None or impact is None:
        return FusedBrainSignal(
            symbol=tech.symbol,
            technical_action=tech_action,
            technical_confidence=tech_conf,
            macro_direction="NEUTRAL",
            macro_conviction=0.0,
            time_horizon="SWING_DAYS",
            fused_action=tech_action,
            fused_confidence=tech_conf,
            position_size_multiplier=1.0,
            alignment="TECHNICAL_ONLY",
            shadow_mode=shadow_mode,
            hypothetical_adjustment="No macro asset research available; retain technical sizing.",
            reasoning="Macro fallback to technical-only evaluation.",
        )

    macro_dir = debate.adjusted_direction
    macro_conv = float(debate.adjusted_conviction)
    horizon = impact.time_horizon
    w = max(0.05, min(0.75, macro_weight))

    hypothetical_action = tech_action
    hypothetical_conf = tech_conf
    hypothetical_mult = 1.0
    alignment = "NEUTRAL"

    if tech_action == "HOLD":
        alignment = "NEUTRAL"
        hypothetical_note = f"Technical HOLD; macro bias is {macro_dir} ({macro_conv:.2f})."
    elif (tech_action == "BUY" and macro_dir == "BULLISH") or (
        tech_action == "SELL" and macro_dir == "BEARISH"
    ):
        alignment = "FULL_ALIGNMENT"
        hypothetical_conf = min(98.0, tech_conf * (1.0 - w * 0.25) + macro_conv * 100.0 * w * 0.45)
        hypothetical_mult = round(min(1.40, 1.0 + macro_conv * 0.35), 3)
        if macro_regime.regime == "HIGH_VOLATILITY":
            hypothetical_mult = round(min(hypothetical_mult, 1.10), 3)
        hypothetical_note = (
            f"Macro aligns ({macro_dir} {macro_conv:.2f}): hypothetical boost sizing to {hypothetical_mult:.2f}x."
        )
    elif (tech_action == "BUY" and macro_dir == "BEARISH") or (
        tech_action == "SELL" and macro_dir == "BULLISH"
    ):
        if macro_conv >= 0.68:
            alignment = "MACRO_VETO"
            hypothetical_action = "HOLD"
            hypothetical_conf = max(10.0, tech_conf * (1.0 - w))
            hypothetical_mult = 0.0
            hypothetical_note = (
                f"Strong opposing macro ({macro_dir} {macro_conv:.2f}): would VETO {tech_action} to HOLD."
            )
        else:
            alignment = "MACRO_CAUTION"
            hypothetical_conf = max(15.0, tech_conf * (1.0 - macro_conv * w))
            hypothetical_mult = round(max(0.35, 1.0 - macro_conv * 0.6), 3)
            hypothetical_note = (
                f"Moderate opposing macro ({macro_dir} {macro_conv:.2f}): would reduce size to {hypothetical_mult:.2f}x."
            )
    else:
        alignment = "NEUTRAL"
        if macro_regime.regime == "HIGH_VOLATILITY":
            hypothetical_mult = 0.75
            hypothetical_note = "Macro neutral in HIGH_VOLATILITY regime: reduce sizing to 0.75x."
        else:
            hypothetical_note = "Macro NEUTRAL: keep 1.0x technical sizing."

    if shadow_mode:
        live_action = tech_action
        live_conf = round(tech_conf, 2)
        live_mult = 1.0
    else:
        live_action = hypothetical_action
        live_conf = round(hypothetical_conf, 2)
        live_mult = hypothetical_mult

    reasoning = (
        f"[{alignment}] Tech={tech_action} ({tech_conf:.1f}%), "
        f"Macro/Debate={macro_dir} ({macro_conv:.2f}, {horizon}, priced-in={debate.priced_in_risk}). "
        f"{'SHADOW_MODE=true (live execution unchanged); ' if shadow_mode else ''}{hypothetical_note}"
    )

    return FusedBrainSignal(
        symbol=tech.symbol,
        technical_action=tech_action,
        technical_confidence=round(tech_conf, 2),
        macro_direction=macro_dir,
        macro_conviction=round(macro_conv, 3),
        time_horizon=horizon,
        fused_action=live_action,
        fused_confidence=live_conf,
        position_size_multiplier=live_mult,
        alignment=alignment,
        shadow_mode=shadow_mode,
        hypothetical_adjustment=hypothetical_note,
        reasoning=reasoning,
    )


class CentralBrainSynthesizer:
    """Orchestrates ingestion, multi-agent research, debate, fusion, memory, and fallback."""

    def __init__(self, data_dir: str | Path | None = None):
        self.ingestion = NewsEconomicIngestionPipeline()
        self.macro_agent = MacroGeopoliticalAgent()
        self.asset_agent = AssetImpactResearchAgent()
        self.debate_agent = BullBearDebateAgent()
        self.memory = ShadowMemoryStore(data_dir=data_dir)

    async def run_cycle(
        self,
        tracked_assets: list[AssetSymbol] | None = None,
        technical_signals: list[dict[str, Any] | TechnicalSignalInput] | None = None,
        current_prices: dict[str, float] | None = None,
        injected_articles: list[dict[str, Any]] | None = None,
        injected_calendar: list[dict[str, Any]] | None = None,
        force_refresh: bool = False,
        disable_llm: bool = False,
        include_live_feeds: bool = True,
        shadow_mode_override: bool | None = None,
        simulate_failure: bool = False,
    ) -> MarketIntelligenceReport:
        """Execute a full macro intelligence cycle returning validated `MarketIntelligenceReport`."""
        assets = list(tracked_assets or DEFAULT_TRACKED_ASSETS)
        prices = current_prices or {}
        shadow_mode = (
            shadow_mode_override
            if shadow_mode_override is not None
            else _env_bool("SHADOW_MODE", True)
        )
        batch_interval_min = int(os.getenv("MACRO_BATCH_INTERVAL_MIN", "30") or 30)
        macro_weight = float(os.getenv("MACRO_INTEL_WEIGHT", "0.35") or 0.35)

        parsed_tech = [
            t if isinstance(t, TechnicalSignalInput) else TechnicalSignalInput.model_validate(t)
            for t in (technical_signals or [])
        ]
        present_syms = {t.symbol for t in parsed_tech}
        for sym in assets:
            if sym not in present_syms:
                parsed_tech.append(
                    TechnicalSignalInput(
                        symbol=sym,
                        action="HOLD",
                        confidence=50.0,
                        current_price=prices.get(sym),
                        regime="UNKNOWN",
                    )
                )

        memory_context = self.memory.resolve_with_prices(prices)

        has_injected = bool(injected_articles or injected_calendar)
        if not force_refresh and not has_injected and not simulate_failure:
            cached = self.memory.load_fresh_cached_report(max_age_minutes=batch_interval_min)
            if cached is not None:
                cached.served_from_cache = True
                cached.shadow_mode = shadow_mode
                cached.memory_context = memory_context
                cached.fused_signals = {
                    ts.symbol: fuse_technical_and_macro(
                        tech=ts,
                        impact=cached.asset_impacts.get(ts.symbol),
                        debate=cached.debates.get(ts.symbol),
                        macro_regime=cached.macro_regime,
                        macro_weight=macro_weight,
                        shadow_mode=shadow_mode,
                    )
                    for ts in parsed_tech
                }
                return cached

        warnings: list[str] = []
        try:
            if simulate_failure:
                raise RuntimeError("Simulated upstream news/LLM outage for fallback verification")

            batch = await self.ingestion.ingest(
                tracked_assets=assets,
                include_live_feeds=include_live_feeds,
                injected_articles=injected_articles,
                injected_calendar=injected_calendar,
            )

            event_driven = bool(has_injected or batch.stats.high_impact_breaking_count > 0)

            macro_regime, macro_warns = await self.macro_agent.analyze(
                batch=batch,
                tracked_assets=assets,
                memory_context=memory_context,
                disable_llm=disable_llm,
            )
            warnings.extend(macro_warns)

            impacts, asset_warns = await self.asset_agent.evaluate_all(
                batch=batch,
                macro_regime=macro_regime,
                tracked_assets=assets,
                memory_context=memory_context,
                disable_llm=disable_llm,
            )
            warnings.extend(asset_warns)

            debates, debate_warns = await self.debate_agent.critique_all(
                impacts=impacts,
                macro_regime=macro_regime,
                batch=batch,
                memory_context=memory_context,
                disable_llm=disable_llm,
            )
            warnings.extend(debate_warns)

            impact_map = {a.symbol: a for a in impacts}
            debate_map = {d.symbol: d for d in debates}
            fused_map = {
                ts.symbol: fuse_technical_and_macro(
                    tech=ts,
                    impact=impact_map.get(ts.symbol),
                    debate=debate_map.get(ts.symbol),
                    macro_regime=macro_regime,
                    macro_weight=macro_weight,
                    shadow_mode=shadow_mode,
                )
                for ts in parsed_tech
            }

            report = MarketIntelligenceReport(
                report_id=uuid.uuid4().hex[:14],
                generated_at_utc=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                shadow_mode=shadow_mode,
                degraded_fallback=False,
                degraded_reasons=warnings,
                batch_interval_minutes=batch_interval_min,
                event_driven_triggered=event_driven,
                served_from_cache=False,
                ingestion_stats=batch.stats,
                macro_regime=macro_regime,
                asset_impacts=impact_map,
                debates=debate_map,
                fused_signals=fused_map,
                memory_context=memory_context,
            )
            report.memory_context = self.memory.record_report(report, prices)
            return MarketIntelligenceReport.model_validate(report.model_dump())

        except Exception as exc:
            warnings.append(f"Graceful fallback to technical-only mode: {exc}")
            fallback_regime = MacroRegimeOutput(
                regime="TRANSITIONAL",
                confidence=0.25,
                central_bank_stance="NEUTRAL",
                inflation_trajectory="UNCERTAIN",
                geopolitical_risk_score=0.0,
                benefiting_assets=[],
                suffering_assets=[],
                key_drivers=["Upstream intelligence degraded; technical-only safeguard active"],
                used_llm=False,
                summary="Degraded fallback mode active - preserving existing technical strategy execution.",
            )
            fused_map = {
                ts.symbol: fuse_technical_and_macro(
                    tech=ts,
                    impact=None,
                    debate=None,
                    macro_regime=fallback_regime,
                    macro_weight=macro_weight,
                    shadow_mode=shadow_mode,
                )
                for ts in parsed_tech
            }
            return MarketIntelligenceReport(
                report_id=uuid.uuid4().hex[:14],
                generated_at_utc=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                shadow_mode=shadow_mode,
                degraded_fallback=True,
                degraded_reasons=warnings,
                batch_interval_minutes=batch_interval_min,
                event_driven_triggered=False,
                served_from_cache=False,
                ingestion_stats=IngestionStats(provider_errors=warnings),
                macro_regime=fallback_regime,
                asset_impacts={},
                debates={},
                fused_signals=fused_map,
                memory_context=memory_context,
            )
