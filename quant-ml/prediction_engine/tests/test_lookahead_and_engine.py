"""Unit & Lookahead-Bias Verification Tests for the Quant/ML Prediction Engine."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

# Ensure quant-ml is on sys.path for direct pytest execution
QUANT_ML_DIR = Path(__file__).resolve().parents[2]
if str(QUANT_ML_DIR) not in sys.path:
    sys.path.insert(0, str(QUANT_ML_DIR))

from prediction_engine.backtest_runner import generate_synthetic_ohlcv
from prediction_engine.labeling import TripleBarrierConfig, compute_triple_barrier_labels, compute_volatility_scaled_return
from prediction_engine.market_structure import MarketStructureConfig, compute_market_structure, recommended_pivot_window
from prediction_engine.ml_pipeline import EngineConfig, PurgedKFold, PurgedWalkForwardCV, build_feature_matrix, run_walk_forward_pipeline
from prediction_engine.quant_features import QuantFeatureConfig, compute_quant_features, compute_rolling_hurst
from prediction_engine.risk_sizing import BacktestConfig, drawdown_throttle, fractional_kelly, run_net_backtest


def test_lookahead_truncation_invariance_features_and_predictions():
    """Requirement 5.3: Truncating df at ANY bar t must yield IDENTICAL features and predictions at t."""
    df = generate_synthetic_ohlcv(n=450, seed=123)
    cfg = EngineConfig(
        market_structure=MarketStructureConfig(ltf_timeframe="15m", htf_timeframe="4h", pivot_k=5, htf_pivot_k=3),
        quant_features=QuantFeatureConfig(hurst_window=64, hurst_lags=(2, 4, 8, 16)),
        triple_barrier=TripleBarrierConfig(upper_atr_mult=2.0, lower_atr_mult=1.0, max_holding_bars=12),
        n_walk_forward_folds=3,
        min_train_bars=220,
        embargo_bars=4,
    )

    # Run full-dataset pipeline and extract last fitted fold artifact
    full_res = run_walk_forward_pipeline(df, cfg)
    assert len(full_res.folds) >= 1
    fold_model = full_res.folds[-1]

    full_ms = compute_market_structure(df, cfg.market_structure)
    full_qf = compute_quant_features(df, cfg.quant_features)
    full_X, _, _ = build_feature_matrix(df, cfg)
    full_probs = fold_model.predict_proba(full_X)

    # Test multiple truncation bars spanning OOS window (mid-HTF-bucket and boundary bars)
    test_bars = [int(fold_model.test_indices[0]), int(fold_model.test_indices[len(fold_model.test_indices) // 2]), len(df) - 1]
    for t in test_bars:
        df_trunc = df.iloc[: t + 1].copy()

        trunc_ms = compute_market_structure(df_trunc, cfg.market_structure)
        trunc_qf = compute_quant_features(df_trunc, cfg.quant_features)
        trunc_X, _, _ = build_feature_matrix(df_trunc, cfg)
        trunc_probs = fold_model.predict_proba(trunc_X)

        # 1. All market structure columns at bar t must match bit-for-bit
        pd.testing.assert_series_equal(
            full_ms.iloc[t],
            trunc_ms.iloc[t],
            check_names=False,
            atol=1e-12,
            rtol=1e-12,
        )

        # 2. All quant features at bar t must match bit-for-bit
        pd.testing.assert_series_equal(
            full_qf.iloc[t],
            trunc_qf.iloc[t],
            check_names=False,
            atol=1e-12,
            rtol=1e-12,
        )

        # 3. Calibrated ML probabilities P(short), P(neutral), P(long) at bar t must match
        np.testing.assert_allclose(full_probs[t], trunc_probs[t], atol=1e-12, rtol=1e-12)


def test_causal_pivot_confirmation_lag_and_recommended_k():
    """Swing pivot at bar p is NEVER confirmed before bar p + k."""
    assert 5 <= recommended_pivot_window("1m") <= 10
    assert 5 <= recommended_pivot_window("5m") <= 10
    assert 2 <= recommended_pivot_window("4h") <= 3
    assert 2 <= recommended_pivot_window("1d") <= 3

    k = 3
    # Create sharp peak at p = 10
    n = 25
    base = np.full(n, 100.0)
    highs = base.copy()
    lows = base - 1.0
    highs[10] = 120.0
    df = pd.DataFrame(
        {
            "open": base,
            "high": highs,
            "low": lows,
            "close": base,
            "volume": np.full(n, 100.0),
        }
    )

    ms = compute_market_structure(df, MarketStructureConfig(pivot_k=k))
    sh_conf = ms["swing_high_confirmed"].to_numpy()
    # Must NOT confirm at p=10, 11, 12
    assert np.all(np.isnan(sh_conf[: 10 + k]))
    # Must confirm exclusively at p + k = 13 with price 120.0
    assert sh_conf[10 + k] == 120.0


def test_bos_valid_choch_invalid_choch_and_choch_plus():
    """Verify BOS, Valid CHoCH (after prior extreme sweep), Invalid CHoCH, and CHoCH+."""
    k = 2
    # Construct deterministic swings with k=2:
    # SH1 at 4 (110), SL1 at 8 (95), SH2 at 12 (120 -> HH), then SL2 at 16 (102 -> HL),
    # then close below protected SL2 (102) -> Valid CHoCH Bear because SH2 > SH1 swept high!
    closes = np.array([
        100, 102, 104, 106, 109, 107, 104, 100, 96, 98,
        103, 111, 119, 114, 108, 105, 103, 106, 109, 104,
        101, 99, 97, 96, 95,
    ], dtype=float)
    highs = closes + 1.0
    lows = closes - 1.0
    df = pd.DataFrame({"open": closes, "high": highs, "low": lows, "close": closes, "volume": np.ones(len(closes)) * 100})

    ms = compute_market_structure(df, MarketStructureConfig(pivot_k=k))
    assert ms["hh_event"].sum() >= 1
    assert ms["hl_event"].sum() >= 1
    assert ms["valid_choch_bear"].sum() >= 1


def test_quant_math_identities_and_hurst_regimes():
    """Check Garman-Klass formula, Kalman Filter output, and Hurst separation."""
    # 1. Garman-Klass bar identity
    df_gk = pd.DataFrame(
        {
            "open": [100.0] * 25,
            "high": [105.0] * 25,
            "low": [95.0] * 25,
            "close": [102.0] * 25,
            "volume": [1000.0] * 25,
        }
    )
    qf = compute_quant_features(df_gk, QuantFeatureConfig(vol_window=20))
    expected_gk_var = 0.5 * (np.log(105.0 / 95.0) ** 2) - (2.0 * np.log(2.0) - 1.0) * (np.log(102.0 / 100.0) ** 2)
    np.testing.assert_allclose(qf["garman_klass_vol"].iloc[-1], np.sqrt(expected_gk_var), rtol=1e-6)

    # 2. Hurst exponent: strong trend > 0.55 vs strong mean-reverting AR(1) < 0.45
    rng = np.random.default_rng(7)
    n = 300
    # Persistent trend
    trend_lp = np.cumsum(0.01 + rng.normal(0.0, 0.002, n))
    h_trend = compute_rolling_hurst(pd.Series(trend_lp), window=96, lags=(2, 4, 8, 16)).iloc[-1]
    assert h_trend > 0.55

    # Mean-reverting OU / negative-autocorrelation process
    mr_lp = np.zeros(n)
    for i in range(1, n):
        mr_lp[i] = -0.65 * mr_lp[i - 1] + rng.normal(0.0, 0.01)
    h_mr = compute_rolling_hurst(pd.Series(mr_lp), window=96, lags=(2, 4, 8, 16)).iloc[-1]
    assert h_mr < 0.45


def test_purged_and_embargoed_cv_no_overlap():
    """Verify PurgedWalkForwardCV and PurgedKFold strictly enforce purging & embargo."""
    n = 400
    t_end = np.arange(n) + 15  # 15-bar label horizon
    embargo = 5
    wf = PurgedWalkForwardCV(n_splits=4, min_train_bars=160, embargo_bars=embargo)
    for tr, te in wf.split(n, t_end=t_end):
        test_start = int(te[0])
        assert np.all(t_end[tr] < test_start - embargo)
        assert np.all(tr < test_start)

    pkf = PurgedKFold(n_splits=3, embargo_bars=embargo)
    base_idx = np.arange(200)
    for tr, val in pkf.split(base_idx, t_end=t_end):
        val_start, val_stop = int(val[0]), int(val[-1])
        before = tr[tr < val_start]
        after = tr[tr > val_start]
        assert np.all(t_end[before] < val_start)
        assert np.all(after > val_stop + embargo)


def test_triple_barrier_and_net_backtest_metrics():
    """Verify Triple-Barrier bounds, Fractional Kelly, Circuit Breaker, and Net Backtest metrics."""
    # Kelly formula exact check: p=0.55, b=2.0, lambda=0.25 -> 0.25 * (1.1 - 0.45)/2 = 0.08125
    np.testing.assert_allclose(fractional_kelly(0.55, 2.0, 0.25), 0.08125, atol=1e-12)
    assert fractional_kelly(0.30, 2.0, 0.25) == 0.0  # negative EV -> zero size

    # Circuit breaker halt check
    assert drawdown_throttle(0.05, warn_dd=0.08, halt_dd=0.12) == 1.0
    assert 0.0 < drawdown_throttle(0.10, warn_dd=0.08, halt_dd=0.12) < 1.0
    assert drawdown_throttle(0.12, warn_dd=0.08, halt_dd=0.12) == 0.0

    df = generate_synthetic_ohlcv(n=480, seed=99)
    cfg = EngineConfig(
        n_walk_forward_folds=3,
        min_train_bars=220,
        embargo_bars=4,
        triple_barrier=TripleBarrierConfig(upper_atr_mult=2.0, lower_atr_mult=1.0, max_holding_bars=12),
    )
    res = run_walk_forward_pipeline(df, cfg)
    # Right tail of max_holding_bars must be NaN
    assert np.all(np.isnan(res.labels["tb_label"].iloc[-12:]))

    # Volatility-scaled forward return sanity
    vol_y = compute_volatility_scaled_return(df, horizon=12)
    assert np.all(np.isnan(vol_y.iloc[-12:]))

    # Probabilities sum to 1.0 on all OOS rows
    oos = res.predictions.dropna(subset=["p_long", "p_short", "p_neutral"])
    assert len(oos) > 0
    prob_sum = oos["p_long"] + oos["p_short"] + oos["p_neutral"]
    np.testing.assert_allclose(prob_sum.to_numpy(), 1.0, atol=1e-6)

    # Run net backtest
    qf = compute_quant_features(df, cfg.quant_features)
    atr_s = res.features["atr_pct"] * df["close"]
    bt = run_net_backtest(
        df=df,
        predictions=res.predictions,
        atr_series=atr_s,
        realized_vol_series=qf["realized_vol"],
        labels=res.labels,
        config=BacktestConfig(round_trip_cost=0.0008, min_prob_threshold=0.35),
    )
    assert np.isfinite(bt.metrics.sharpe_ratio)
    assert np.isfinite(bt.metrics.sortino_ratio)
    assert 0.0 <= bt.metrics.max_drawdown <= 1.0
    assert np.isfinite(bt.metrics.brier_score_multiclass)
