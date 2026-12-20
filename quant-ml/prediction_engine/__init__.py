"""Non-repainting quantitative & machine learning trading prediction engine.

Modules:
    - market_structure: Zero-lookahead fractal pivots, trend state machine, BOS/Valid CHoCH/CHoCH+, FVG, and MTF alignment.
    - quant_features: Stationary log returns, Garman-Klass volatility, rolling Z-scores, 1D Kalman Filter, rolling Hurst exponent, and VWAP momentum.
    - labeling: Causal-entry Triple-Barrier labeling and volatility-normalized forward returns with barrier exit timestamps.
    - ml_pipeline: Purged & Embargoed Walk-Forward CV, LightGBM + out-of-fold Isotonic/Platt probability calibration.
    - risk_sizing: Fractional Kelly Criterion sizing, volatility targeting, drawdown circuit breaker, and net-of-cost backtest evaluation metrics.
"""

from .market_structure import (
    MarketStructureConfig,
    compute_atr,
    compute_market_structure,
    recommended_pivot_window,
)
from .quant_features import (
    QuantFeatureConfig,
    compute_quant_features,
    kalman_filter_1d,
)
from .labeling import (
    TripleBarrierConfig,
    compute_triple_barrier_labels,
    compute_volatility_scaled_return,
)
from .ml_pipeline import (
    EngineConfig,
    MLPipelineResult,
    PurgedWalkForwardCV,
    build_feature_matrix,
    run_walk_forward_pipeline,
)
from .risk_sizing import (
    BacktestConfig,
    BacktestMetrics,
    BacktestResult,
    compute_brier_scores,
    fractional_kelly,
    run_net_backtest,
)

__all__ = [
    "MarketStructureConfig",
    "compute_atr",
    "compute_market_structure",
    "recommended_pivot_window",
    "QuantFeatureConfig",
    "compute_quant_features",
    "kalman_filter_1d",
    "TripleBarrierConfig",
    "compute_triple_barrier_labels",
    "compute_volatility_scaled_return",
    "EngineConfig",
    "MLPipelineResult",
    "PurgedWalkForwardCV",
    "build_feature_matrix",
    "run_walk_forward_pipeline",
    "BacktestConfig",
    "BacktestMetrics",
    "BacktestResult",
    "compute_brier_scores",
    "fractional_kelly",
    "run_net_backtest",
]
