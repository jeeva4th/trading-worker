"""Machine Learning Pipeline: Purged & Embargoed Walk-Forward CV + Calibrated LightGBM.

Mathematical Specification
--------------------------
1. **Purged and Embargoed Walk-Forward Cross-Validation:**
   Given time-ordered observations :math:`t \\in \\{0, \\dots, N-1\\}` with Triple-Barrier
   label completion indices :math:`t_{\\text{end}}(t)`:
   - For outer walk-forward fold :math:`m` with test window :math:`[t_{\\text{start}}^{(m)}, t_{\\text{end}}^{(m)}]`:
     .. math::
         \\mathcal{I}_{\\text{train}}^{(m)} = \\bigl\\{i < t_{\\text{start}}^{(m)} : t_{\\text{end}}(i) < t_{\\text{start}}^{(m)} - E_{\\text{embargo}}\\bigr\\}
     ensuring zero temporal overlap between any training label horizon and the test window.
   - Inside :math:`\\mathcal{I}_{\\text{train}}^{(m)}`, an inner :math:`K`-fold **PurgedKFold**
     constructs out-of-fold validation predictions where fold :math:`j`'s training subset purges
     observations overlapping :math:`\\mathcal{I}_{\\text{val}}^{(j)}` and applies a post-validation
     embargo of :math:`E_{\\text{embargo}}` bars.

2. **Class-Balanced + Focal-Weighted Gradient Boosted Trees (LightGBM):**
   With class priors :math:`\\pi_c`, balanced base weights :math:`w_c = \\frac{N}{C \\cdot N_c}`,
   and focal modulation factor :math:`(1 - p_{\\text{stage1}}(y_i \\mid x_i))^{\\gamma}` (:math:`\\gamma \\ge 0`):
   .. math::
       \\mathcal{L}_{\\text{focal}}(y_i, \\hat{p}_i) = -w_{y_i}\\bigl(1 - \\hat{p}_{i, y_i}\\bigr)^{\\gamma} \\ln(\\hat{p}_{i, y_i})

3. **Out-of-Fold Probability Calibration (Isotonic / Platt):**
   Strictly inside each training fold, raw out-of-fold probabilities :math:`\\hat{p}_{\\text{oof}}`
   are mapped to calibrated directional probabilities via either:
   - **Isotonic Regression (PAVA):** non-parametric monotone mapping :math:`m_c(\\hat{p}_{\\text{oof}, c})`, or
   - **Platt Scaling:** logistic sigmoid :math:`\\sigma(a_c \\operatorname{logit}(\\hat{p}_{\\text{oof}, c}) + b_c)`,
   followed by simplex normalization :math:`\\tilde{P}(y=c) = \\frac{m_c}{\\sum_{k \\in \\{-1,0,1\\}} m_k}`.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, Iterator, List, Literal, Optional, Tuple

import numpy as np
import pandas as pd
from lightgbm import LGBMClassifier
from sklearn.impute import SimpleImputer
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import RobustScaler

from .labeling import TripleBarrierConfig, compute_triple_barrier_labels
from .market_structure import MarketStructureConfig, compute_market_structure
from .quant_features import QuantFeatureConfig, compute_quant_features

_EPS = 1e-12
CLASSES = (-1, 0, 1)

STATIONARY_MS_FEATURES = [
    "hh_event",
    "hl_event",
    "lh_event",
    "ll_event",
    "trend_state",
    "bos_bull",
    "bos_bear",
    "bos_signal",
    "valid_choch_bull",
    "valid_choch_bear",
    "valid_choch_signal",
    "invalid_choch_bull",
    "invalid_choch_bear",
    "choch_plus_bull",
    "choch_plus_bear",
    "choch_plus_signal",
    "dist_swing_high_atr",
    "dist_swing_low_atr",
    "dist_bull_fvg_atr",
    "dist_bear_fvg_atr",
    "dist_nearest_fvg_atr",
    "active_fvg_count",
    "bars_since_bos",
    "bars_since_choch",
    "bars_since_choch_plus",
    "htf_trend_state",
    "mtf_alignment",
]

STATIONARY_QUANT_FEATURES = [
    "log_ret_1",
    "log_ret_3",
    "log_ret_5",
    "log_ret_10",
    "log_ret_20",
    "log_ret_60",
    "realized_vol",
    "garman_klass_vol",
    "gk_rv_ratio",
    "atr_pct",
    "price_zscore",
    "volume_zscore",
    "kf_velocity",
    "kf_velocity_vol_norm",
    "kf_innovation_z",
    "kf_spread_atr",
    "hurst_exponent",
    "hurst_regime",
    "vwap_zscore",
    "candle_body_efficiency",
    "candle_abs_efficiency",
    "rel_volume",
    "vol_weighted_momentum",
    "kaufman_efficiency_ratio",
]


@dataclass(frozen=True)
class EngineConfig:
    """Top-level configuration unifying system, market structure, quant math, labeling, and ML."""

    asset: str = "BTC/USDT"
    trading_style: str = "Regime-Adaptive Intraday Momentum / Swing Trend-Following"
    round_trip_cost: float = 0.0008  # 0.08% = 8 bps
    market_structure: MarketStructureConfig = field(default_factory=MarketStructureConfig)
    quant_features: QuantFeatureConfig = field(default_factory=QuantFeatureConfig)
    triple_barrier: TripleBarrierConfig = field(default_factory=TripleBarrierConfig)
    n_walk_forward_folds: int = 4
    min_train_bars: int = 240
    embargo_bars: int = 6
    inner_calib_folds: int = 3
    calibration_method: Literal["isotonic", "platt"] = "isotonic"
    focal_gamma: float = 1.5
    random_state: int = 42
    lgbm_params: Dict[str, object] = field(
        default_factory=lambda: {
            "n_estimators": 160,
            "learning_rate": 0.04,
            "num_leaves": 15,
            "max_depth": 4,
            "min_child_samples": 20,
            "subsample": 0.85,
            "colsample_bytree": 0.85,
            "reg_alpha": 0.5,
            "reg_lambda": 1.0,
            "verbosity": -1,
        }
    )


class PurgedWalkForwardCV:
    """Expanding-window Walk-Forward splitter with label-horizon purging and embargo."""

    def __init__(
        self,
        n_splits: int = 4,
        min_train_bars: int = 240,
        embargo_bars: int = 6,
    ) -> None:
        self.n_splits = max(1, int(n_splits))
        self.min_train_bars = max(30, int(min_train_bars))
        self.embargo_bars = max(0, int(embargo_bars))

    def split(
        self,
        n_samples: int,
        t_end: Optional[np.ndarray] = None,
    ) -> Iterator[Tuple[np.ndarray, np.ndarray]]:
        if n_samples <= self.min_train_bars + self.n_splits:
            raise ValueError(
                f"Insufficient samples ({n_samples}) for min_train_bars={self.min_train_bars} and n_splits={self.n_splits}."
            )
        remaining = n_samples - self.min_train_bars
        fold_size = max(1, remaining // self.n_splits)

        for k in range(self.n_splits):
            test_start = self.min_train_bars + k * fold_size
            test_end = n_samples if k == self.n_splits - 1 else min(n_samples, test_start + fold_size)
            if test_start >= n_samples or test_start >= test_end:
                break

            purge_cutoff = test_start - self.embargo_bars
            cand_train = np.arange(0, test_start, dtype=np.int64)
            if t_end is not None:
                valid_mask = (t_end[cand_train] >= 0) & (t_end[cand_train] < purge_cutoff)
                train_idx = cand_train[valid_mask]
            else:
                train_idx = cand_train[cand_train < purge_cutoff]

            test_idx = np.arange(test_start, test_end, dtype=np.int64)
            if len(train_idx) >= 20 and len(test_idx) >= 1:
                yield train_idx, test_idx


class PurgedKFold:
    """Contiguous K-Fold splitter inside a training fold with purging & embargo for OOF calibration."""

    def __init__(self, n_splits: int = 3, embargo_bars: int = 6) -> None:
        self.n_splits = max(2, int(n_splits))
        self.embargo_bars = max(0, int(embargo_bars))

    def split(
        self,
        indices: np.ndarray,
        t_end: Optional[np.ndarray] = None,
    ) -> Iterator[Tuple[np.ndarray, np.ndarray]]:
        m = len(indices)
        if m < self.n_splits * 10:
            raise ValueError(f"Need at least {self.n_splits * 10} samples for inner PurgedKFold, got {m}.")

        val_blocks = np.array_split(indices, self.n_splits)
        for val_idx in val_blocks:
            val_start = int(val_idx[0])
            val_stop = int(val_idx[-1])

            # Purge training observations before val_start whose labels overlap val_start
            before_mask = indices < val_start
            if t_end is not None:
                before_mask &= (t_end[indices] >= 0) & (t_end[indices] < val_start)

            # Embargo observations immediately following val_stop
            after_mask = indices > (val_stop + self.embargo_bars)
            train_idx = indices[before_mask | after_mask]
            if len(train_idx) >= 15 and len(val_idx) >= 5:
                yield train_idx, val_idx


class MulticlassCalibrator:
    """One-vs-rest Isotonic or Platt probability calibrator with simplex renormalization."""

    def __init__(self, method: Literal["isotonic", "platt"] = "isotonic") -> None:
        self.method = method
        self.calibrators: Dict[int, object] = {}
        self.class_priors: Dict[int, float] = {}

    def fit(self, probs: np.ndarray, y: np.ndarray) -> "MulticlassCalibrator":
        self.calibrators.clear()
        self.class_priors.clear()
        for col_idx, cls in enumerate(CLASSES):
            y_bin = (y == cls).astype(np.int32)
            p_raw = np.clip(probs[:, col_idx], 1e-6, 1.0 - 1e-6)
            self.class_priors[cls] = float(np.mean(y_bin)) if len(y_bin) > 0 else 1.0 / 3.0

            if len(np.unique(y_bin)) < 2:
                self.calibrators[cls] = None
                continue

            if self.method == "isotonic":
                iso = IsotonicRegression(y_min=0.0, y_max=1.0, out_of_bounds="clip")
                iso.fit(p_raw, y_bin)
                self.calibrators[cls] = iso
            else:
                logit = np.log(p_raw / (1.0 - p_raw)).reshape(-1, 1)
                lr = LogisticRegression(C=1.0, solver="lbfgs")
                lr.fit(logit, y_bin)
                self.calibrators[cls] = lr
        return self

    def predict_proba(self, probs: np.ndarray) -> np.ndarray:
        n = probs.shape[0]
        cal = np.zeros((n, len(CLASSES)), dtype=np.float64)
        for col_idx, cls in enumerate(CLASSES):
            p_raw = np.clip(probs[:, col_idx], 1e-6, 1.0 - 1e-6)
            model = self.calibrators.get(cls)
            if model is None:
                cal[:, col_idx] = self.class_priors.get(cls, 1.0 / 3.0)
            elif self.method == "isotonic":
                cal[:, col_idx] = model.predict(p_raw)
            else:
                logit = np.log(p_raw / (1.0 - p_raw)).reshape(-1, 1)
                cal[:, col_idx] = model.predict_proba(logit)[:, 1]

        cal = np.clip(cal, 1e-6, 1.0)
        row_sums = cal.sum(axis=1, keepdims=True)
        return cal / np.maximum(row_sums, _EPS)


@dataclass
class FoldArtifact:
    """Self-contained fold model (imputer, scaler, classifier, calibrator) fitted strictly on train_idx."""

    fold_id: int
    train_indices: np.ndarray
    test_indices: np.ndarray
    feature_names: List[str]
    imputer: SimpleImputer
    scaler: RobustScaler
    classifier: LGBMClassifier
    present_classes: np.ndarray
    calibrator: MulticlassCalibrator

    def predict_proba(self, X_df: pd.DataFrame) -> np.ndarray:
        """Predict calibrated [P(short), P(neutral), P(long)] without future leakage."""
        X_arr = X_df[self.feature_names].to_numpy(dtype=np.float64)
        X_imp = self.imputer.transform(X_arr)
        X_scl = self.scaler.transform(X_imp)
        raw = self._align_raw_proba(self.classifier.predict_proba(X_scl))
        return self.calibrator.predict_proba(raw)

    def _align_raw_proba(self, raw_proba: np.ndarray) -> np.ndarray:
        out = np.full((raw_proba.shape[0], len(CLASSES)), 1e-6, dtype=np.float64)
        for src_i, cls in enumerate(self.present_classes):
            if int(cls) in CLASSES:
                dst_i = CLASSES.index(int(cls))
                out[:, dst_i] = raw_proba[:, src_i]
        out /= np.maximum(out.sum(axis=1, keepdims=True), _EPS)
        return out


@dataclass
class MLPipelineResult:
    """Outputs from Walk-Forward Cross-Validation."""

    features: pd.DataFrame
    labels: pd.DataFrame
    feature_names: List[str]
    predictions: pd.DataFrame  # Out-of-sample calibrated P(short), P(neutral), P(long), pred_class
    folds: List[FoldArtifact]


def build_feature_matrix(
    df: pd.DataFrame,
    config: Optional[EngineConfig] = None,
) -> Tuple[pd.DataFrame, pd.DataFrame, List[str]]:
    """Compute strictly causal Market Structure + Quant Math feature matrix."""
    cfg = config or EngineConfig()
    ms_df = compute_market_structure(df, cfg.market_structure)
    qf_df = compute_quant_features(df, cfg.quant_features)

    combined = pd.concat([ms_df, qf_df], axis=1)
    feature_names = [c for c in (STATIONARY_MS_FEATURES + STATIONARY_QUANT_FEATURES) if c in combined.columns]
    X_df = combined[feature_names].replace([np.inf, -np.inf], np.nan)
    return X_df, ms_df, feature_names


def _fit_lgbm_with_focal_weights(
    X_train: np.ndarray,
    y_train: np.ndarray,
    cfg: EngineConfig,
    oof_probs_stage1: Optional[np.ndarray] = None,
) -> Tuple[LGBMClassifier, np.ndarray]:
    """Fit class-balanced LightGBM, optionally with focal sample weights (1 - p_y)^gamma."""
    params = dict(cfg.lgbm_params)
    params.setdefault("random_state", cfg.random_state)
    params["class_weight"] = "balanced"

    present = np.sort(np.unique(y_train)).astype(int)
    if len(present) > 2:
        params["objective"] = "multiclass"
        params["num_class"] = len(present)
    else:
        params["objective"] = "binary"

    sample_weight = None
    if cfg.focal_gamma > 0.0 and oof_probs_stage1 is not None:
        p_true = np.zeros(len(y_train), dtype=np.float64)
        for i, cls_val in enumerate(y_train):
            col = CLASSES.index(int(cls_val))
            p_true[i] = np.clip(oof_probs_stage1[i, col], 1e-4, 1.0 - 1e-4)
        sample_weight = np.power(1.0 - p_true, cfg.focal_gamma)

    clf = LGBMClassifier(**params)
    clf.fit(X_train, y_train, sample_weight=sample_weight)
    return clf, np.asarray(clf.classes_, dtype=int)


def _align_proba(raw_proba: np.ndarray, present_classes: np.ndarray) -> np.ndarray:
    out = np.full((raw_proba.shape[0], len(CLASSES)), 1e-6, dtype=np.float64)
    for src_i, cls in enumerate(present_classes):
        if int(cls) in CLASSES:
            out[:, CLASSES.index(int(cls))] = raw_proba[:, src_i]
    out /= np.maximum(out.sum(axis=1, keepdims=True), _EPS)
    return out


def _fit_single_fold(
    fold_id: int,
    X_df: pd.DataFrame,
    y_arr: np.ndarray,
    t_end_arr: np.ndarray,
    train_idx: np.ndarray,
    test_idx: np.ndarray,
    feature_names: List[str],
    cfg: EngineConfig,
) -> FoldArtifact:
    """Fit imputer, scaler, LGBM, and OOF calibrator strictly inside train_idx."""
    X_tr_raw = X_df.iloc[train_idx][feature_names].to_numpy(dtype=np.float64)
    y_tr = y_arr[train_idx].astype(int)

    # 1. Generate strictly purged & embargoed inner OOF probabilities for calibration (+ optional focal weighting)
    oof_probs = np.full((len(train_idx), len(CLASSES)), np.nan, dtype=np.float64)
    if len(train_idx) >= cfg.inner_calib_folds * 15:
        inner_cv = PurgedKFold(n_splits=cfg.inner_calib_folds, embargo_bars=cfg.embargo_bars)
        local_to_global = train_idx
        global_to_local = {int(g): i for i, g in enumerate(local_to_global)}

        for tr_global, val_global in inner_cv.split(local_to_global, t_end=t_end_arr):
            tr_loc = [global_to_local[int(g)] for g in tr_global]
            val_loc = [global_to_local[int(g)] for g in val_global]

            imp_i = SimpleImputer(strategy="median", keep_empty_features=True)
            scl_i = RobustScaler()
            X_i_tr = scl_i.fit_transform(imp_i.fit_transform(X_tr_raw[tr_loc]))
            X_i_val = scl_i.transform(imp_i.transform(X_tr_raw[val_loc]))

            clf_i, cls_i = _fit_lgbm_with_focal_weights(X_i_tr, y_tr[tr_loc], cfg)
            oof_probs[val_loc] = _align_proba(clf_i.predict_proba(X_i_val), cls_i)

    # 2. Fit outer fold preprocessing & LightGBM strictly on train_idx
    imputer = SimpleImputer(strategy="median", keep_empty_features=True)
    scaler = RobustScaler()
    X_tr_scl = scaler.fit_transform(imputer.fit_transform(X_tr_raw))

    valid_oof_mask = np.all(np.isfinite(oof_probs), axis=1)
    focal_input = oof_probs if valid_oof_mask.all() else None
    clf, present_classes = _fit_lgbm_with_focal_weights(X_tr_scl, y_tr, cfg, oof_probs_stage1=focal_input)

    # 3. Fit probability calibrator strictly on inner OOF predictions (no in-sample overfitting)
    calibrator = MulticlassCalibrator(method=cfg.calibration_method)
    if np.sum(valid_oof_mask) >= 30:
        calibrator.fit(oof_probs[valid_oof_mask], y_tr[valid_oof_mask])
    else:
        # Fallback if fold is very small: use class priors / identity-safe fit
        fallback_probs = _align_proba(clf.predict_proba(X_tr_scl), present_classes)
        calibrator.fit(fallback_probs, y_tr)

    return FoldArtifact(
        fold_id=fold_id,
        train_indices=train_idx,
        test_indices=test_idx,
        feature_names=feature_names,
        imputer=imputer,
        scaler=scaler,
        classifier=clf,
        present_classes=present_classes,
        calibrator=calibrator,
    )


def run_walk_forward_pipeline(
    df: pd.DataFrame,
    config: Optional[EngineConfig] = None,
) -> MLPipelineResult:
    """Run full zero-lookahead feature build + Purged/Embargoed Walk-Forward ML pipeline."""
    cfg = config or EngineConfig()
    X_df, ms_df, feature_names = build_feature_matrix(df, cfg)
    labels_df = compute_triple_barrier_labels(df, cfg.triple_barrier, atr_series=ms_df["atr_14"])

    n = len(df)
    y_arr = labels_df["tb_label"].to_numpy(dtype=np.float64)
    t_end_arr = labels_df["tb_t_hit"].to_numpy(dtype=np.int64)

    # Ensure sufficient valid history before starting walk-forward folds
    valid_label_mask = np.isfinite(y_arr) & (t_end_arr >= 0)
    cv = PurgedWalkForwardCV(
        n_splits=cfg.n_walk_forward_folds,
        min_train_bars=cfg.min_train_bars,
        embargo_bars=cfg.embargo_bars,
    )

    p_short = np.full(n, np.nan, dtype=np.float64)
    p_neutral = np.full(n, np.nan, dtype=np.float64)
    p_long = np.full(n, np.nan, dtype=np.float64)
    fold_ids = np.full(n, -1, dtype=np.int32)

    folds: List[FoldArtifact] = []
    for fold_id, (raw_train_idx, test_idx) in enumerate(cv.split(n, t_end=t_end_arr)):
        train_idx = raw_train_idx[valid_label_mask[raw_train_idx]]
        if len(train_idx) < 30:
            continue

        artifact = _fit_single_fold(
            fold_id=fold_id,
            X_df=X_df,
            y_arr=y_arr,
            t_end_arr=t_end_arr,
            train_idx=train_idx,
            test_idx=test_idx,
            feature_names=feature_names,
            cfg=cfg,
        )
        folds.append(artifact)

        probs_test = artifact.predict_proba(X_df.iloc[test_idx])
        p_short[test_idx] = probs_test[:, 0]
        p_neutral[test_idx] = probs_test[:, 1]
        p_long[test_idx] = probs_test[:, 2]
        fold_ids[test_idx] = fold_id

    pred_class = np.full(n, np.nan, dtype=np.float64)
    oos_mask = np.isfinite(p_short) & np.isfinite(p_neutral) & np.isfinite(p_long)
    if np.any(oos_mask):
        mat = np.column_stack([p_short[oos_mask], p_neutral[oos_mask], p_long[oos_mask]])
        idx_max = np.argmax(mat, axis=1)
        pred_class[oos_mask] = np.array([CLASSES[i] for i in idx_max], dtype=np.float64)

    predictions = pd.DataFrame(
        {
            "p_short": p_short,
            "p_neutral": p_neutral,
            "p_long": p_long,
            "pred_class": pred_class,
            "fold_id": fold_ids,
        },
        index=df.index,
    )

    return MLPipelineResult(
        features=X_df,
        labels=labels_df,
        feature_names=feature_names,
        predictions=predictions,
        folds=folds,
    )
