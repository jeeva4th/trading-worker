"""Strict Pydantic v2 schemas for the Multi-Agent News & Macroeconomic Intelligence Layer."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal
from pydantic import BaseModel, Field, field_validator


AssetSymbol = str
MacroRegimeType = Literal["RISK_ON", "RISK_OFF", "HIGH_VOLATILITY", "TRANSITIONAL"]
DirectionType = Literal["BULLISH", "BEARISH", "NEUTRAL"]
TimeHorizonType = Literal["SCALP_INTRADAY", "SWING_DAYS", "MACRO_WEEKS"]
ActionType = Literal["BUY", "SELL", "HOLD"]


class NewsArticle(BaseModel):
    """Normalized, deduplicated news item with strict UTC timestamp and recency weight."""

    article_id: str
    title: str
    summary: str = ""
    source: str
    provider: str = "rss"
    url: str = ""
    published_at_utc: str
    published_ts: float
    age_hours: float = Field(ge=0.0)
    recency_weight: float = Field(ge=0.0, le=1.0)
    credibility_score: float = Field(ge=0.0, le=1.0, default=0.75)
    is_breaking_high_impact: bool = False
    event_category: str = "GENERAL_MACRO"
    matched_assets: list[str] = Field(default_factory=list)
    indirect_macro_links: list[str] = Field(default_factory=list)
    sentiment_hint: float = Field(ge=-1.0, le=1.0, default=0.0)


class EconomicCalendarEvent(BaseModel):
    """Structured macroeconomic release or central bank calendar event."""

    event_id: str
    title: str
    country: str = "US"
    indicator: str = "MACRO"
    impact: Literal["HIGH", "MEDIUM", "LOW"] = "MEDIUM"
    scheduled_utc: str
    actual: str | None = None
    forecast: str | None = None
    previous: str | None = None
    surprise_direction: Literal[
        "DOVISH", "HAWKISH", "BEAT", "MISS", "BULLISH", "BEARISH", "NEUTRAL"
    ] = "NEUTRAL"
    affected_assets: list[str] = Field(default_factory=list)
    recency_weight: float = Field(ge=0.0, le=1.0, default=1.0)


class IngestionStats(BaseModel):
    """Diagnostics for news & macro ingestion, deduplication, and staleness filtering."""

    raw_articles_count: int = 0
    deduplicated_count: int = 0
    stale_filtered_count: int = 0
    kept_articles_count: int = 0
    calendar_events_count: int = 0
    high_impact_breaking_count: int = 0
    active_providers: list[str] = Field(default_factory=list)
    provider_errors: list[str] = Field(default_factory=list)


class IngestionBatch(BaseModel):
    """Output of the asynchronous News & Economic Data Ingestion Pipeline."""

    fetched_at_utc: str
    articles: list[NewsArticle] = Field(default_factory=list)
    calendar_events: list[EconomicCalendarEvent] = Field(default_factory=list)
    stats: IngestionStats = Field(default_factory=IngestionStats)


class MacroRegimeOutput(BaseModel):
    """Structured output of the Macro & Geopolitical Research Agent."""

    regime: MacroRegimeType
    confidence: float = Field(ge=0.0, le=1.0)
    central_bank_stance: Literal["DOVISH", "HAWKISH", "NEUTRAL", "MIXED"] = "NEUTRAL"
    inflation_trajectory: Literal["COOLING", "REACCELERATING", "STICKY", "UNCERTAIN"] = "UNCERTAIN"
    geopolitical_risk_score: float = Field(ge=0.0, le=1.0, default=0.25)
    benefiting_assets: list[str] = Field(default_factory=list)
    suffering_assets: list[str] = Field(default_factory=list)
    key_drivers: list[str] = Field(default_factory=list)
    used_llm: bool = False
    summary: str

    @field_validator("confidence", "geopolitical_risk_score")
    @classmethod
    def _clamp_unit(cls, v: float) -> float:
        return round(max(0.0, min(1.0, float(v))), 4)


class AssetImpactOutput(BaseModel):
    """Structured directional forecast for a single tracked asset."""

    symbol: str
    direction: DirectionType
    conviction: float = Field(ge=0.0, le=1.0)
    time_horizon: TimeHorizonType
    catalysts: list[str] = Field(default_factory=list)
    indirect_macro_links: list[str] = Field(default_factory=list)
    news_sentiment_score: float = Field(ge=-1.0, le=1.0, default=0.0)
    macro_alignment: Literal["ALIGNED", "HEADWIND", "NEUTRAL"] = "NEUTRAL"
    used_llm: bool = False
    rationale: str

    @field_validator("conviction")
    @classmethod
    def _round_conv(cls, v: float) -> float:
        return round(max(0.0, min(1.0, float(v))), 4)


class DebateCritiqueOutput(BaseModel):
    """Adversarial Bull vs Bear critique and calibrated conviction output."""

    symbol: str
    initial_direction: DirectionType
    initial_conviction: float = Field(ge=0.0, le=1.0)
    bull_researcher_case: list[str] = Field(default_factory=list)
    bear_researcher_case: list[str] = Field(default_factory=list)
    bull_score: float = Field(ge=0.0, le=1.0)
    bear_score: float = Field(ge=0.0, le=1.0)
    priced_in_risk: Literal["LOW", "MODERATE", "HIGH"] = "MODERATE"
    adjusted_direction: DirectionType
    adjusted_conviction: float = Field(ge=0.0, le=1.0)
    conviction_delta: float = Field(ge=-1.0, le=1.0)
    used_llm: bool = False
    synthesis: str


class TechnicalSignalInput(BaseModel):
    """Existing bot quantitative/technical signal input for central brain fusion."""

    symbol: str
    action: ActionType = "HOLD"
    confidence: float = Field(ge=0.0, le=100.0, default=50.0)
    current_price: float | None = None
    regime: str = "UNKNOWN"


class FusedBrainSignal(BaseModel):
    """Combined Technical + Macro/News intelligence signal consumed by the central brain."""

    symbol: str
    technical_action: ActionType
    technical_confidence: float = Field(ge=0.0, le=100.0)
    macro_direction: DirectionType
    macro_conviction: float = Field(ge=0.0, le=1.0)
    time_horizon: TimeHorizonType
    fused_action: ActionType
    fused_confidence: float = Field(ge=0.0, le=100.0)
    position_size_multiplier: float = Field(ge=0.0, le=1.5, default=1.0)
    alignment: Literal["FULL_ALIGNMENT", "MACRO_VETO", "MACRO_CAUTION", "TECHNICAL_ONLY", "NEUTRAL"] = "NEUTRAL"
    shadow_mode: bool = True
    hypothetical_adjustment: str = ""
    reasoning: str


class MemoryPredictionRecord(BaseModel):
    """Persisted directional prediction record for cross-cycle accuracy tracking."""

    prediction_id: str
    timestamp_utc: str
    symbol: str
    regime: MacroRegimeType
    predicted_direction: DirectionType
    conviction: float = Field(ge=0.0, le=1.0)
    time_horizon: TimeHorizonType
    entry_price: float | None = None
    catalysts: list[str] = Field(default_factory=list)
    resolved: bool = False
    actual_return_pct: float | None = None
    outcome: Literal["PENDING", "CORRECT", "INCORRECT", "FLAT"] = "PENDING"


class MemoryContextSummary(BaseModel):
    """Cross-cycle awareness summary supplied to research & synthesis agents."""

    total_predictions: int = 0
    resolved_predictions: int = 0
    directional_accuracy_pct: float | None = None
    recent_regimes: list[str] = Field(default_factory=list)
    recent_catalysts: list[str] = Field(default_factory=list)
    calibration_note: str = "Warming up cross-cycle prediction memory."


class MarketIntelligenceReport(BaseModel):
    """Strict top-level JSON schema consumed by the trading bot's central brain."""

    schema_version: str = "1.0.0"
    report_id: str
    generated_at_utc: str = Field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    )
    shadow_mode: bool = True
    degraded_fallback: bool = False
    degraded_reasons: list[str] = Field(default_factory=list)
    batch_interval_minutes: int = 30
    event_driven_triggered: bool = False
    served_from_cache: bool = False
    ingestion_stats: IngestionStats
    macro_regime: MacroRegimeOutput
    asset_impacts: dict[str, AssetImpactOutput] = Field(default_factory=dict)
    debates: dict[str, DebateCritiqueOutput] = Field(default_factory=dict)
    fused_signals: dict[str, FusedBrainSignal] = Field(default_factory=dict)
    memory_context: MemoryContextSummary = Field(default_factory=MemoryContextSummary)
