"""Adapter 2: Microsoft Qlib Quantitative Alpha158 + LightGBM Return Forecasting (`adapters/qlib_alpha.py`).

Implements causal backward-only Alpha158 price-volume factor computation derived from
`integrations/external_repos/qlib/qlib/contrib/data/handler.py`, paired with isolated
`integrations/.venvs/qlib_ml` LightGBM training & walk-forward inference (`subprocess` JSON IPC
to preserve zero root `.venv` dependency conflict).
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from pydantic import BaseModel, Field

REPO_PATH = Path(__file__).resolve().parents[1] / "external_repos" / "qlib"
ISOLATED_ML_PYTHON = (
    Path(__file__).resolve().parents[1]
    / ".venvs"
    / "qlib_ml"
    / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
)


class QlibAlphaSignal(BaseModel):
    symbol: str
    alpha_score: float = Field(ge=-1.0, le=1.0)
    expected_return_pct: float
    confidence: float = Field(ge=0.0, le=1.0)
    model_backend: str
    feature_count: int
    top_factors: dict[str, float] = Field(default_factory=dict)
    qlib_repo_present: bool = False


def compute_alpha158_factors(candles: list[dict[str, Any]]) -> pd.DataFrame:
    """Compute strictly causal backward-looking Alpha158-style factors (no future shift!)."""
    if len(candles) < 35:
        return pd.DataFrame()

    df = pd.DataFrame(candles).copy()
    o = df["open"].astype(float).clip(lower=1e-9)
    h = df["high"].astype(float).clip(lower=1e-9)
    l = df["low"].astype(float).clip(lower=1e-9)
    c = df["close"].astype(float).clip(lower=1e-9)
    v = df["volume"].astype(float).clip(lower=1.0)

    # Kbar geometry features (Qlib Alpha158 base)
    hl_range = (h - l + 1e-9)
    feats: dict[str, pd.Series] = {
        "KMID": (c - o) / o,
        "KLEN": (h - l) / o,
        "KMID2": (c - o) / hl_range,
        "KUP": (h - pd.concat([o, c], axis=1).max(axis=1)) / o,
        "KLOW": (pd.concat([o, c], axis=1).min(axis=1) - l) / o,
        "KSFT": (2 * c - h - l) / hl_range,
    }

    ret1 = c.pct_change().fillna(0.0)
    log_v = np.log1p(v)
    v_chg = log_v.diff().fillna(0.0)

    # Multi-horizon causal rolling windows matching Qlib Alpha158 (5, 10, 20, 30, 60)
    for w in (5, 10, 20, 30):
        ma = c.rolling(w, min_periods=w).mean()
        std = c.rolling(w, min_periods=w).std().fillna(0.0)
        roll_max = h.rolling(w, min_periods=w).max()
        roll_min = l.rolling(w, min_periods=w).min()
        vma = v.rolling(w, min_periods=w).mean().clip(lower=1.0)

        feats[f"ROC{w}"] = c.pct_change(w)
        feats[f"MA{w}"] = ma / c - 1.0
        feats[f"STD{w}"] = std / c
        feats[f"MAX{w}"] = roll_max / c - 1.0
        feats[f"MIN{w}"] = roll_min / c - 1.0
        feats[f"RSV{w}"] = (c - roll_min) / (roll_max - roll_min + 1e-9)
        feats[f"QTLU{w}"] = c.rolling(w, min_periods=w).quantile(0.8) / c - 1.0
        feats[f"QTLD{w}"] = c.rolling(w, min_periods=w).quantile(0.2) / c - 1.0
        feats[f"CNTP{w}"] = (ret1 > 0).rolling(w, min_periods=w).mean()
        feats[f"CNTD{w}"] = ((ret1 > 0).astype(float) - (ret1 < 0).astype(float)).rolling(w, min_periods=w).mean()
        feats[f"VMA{w}"] = vma / v - 1.0
        feats[f"VSTD{w}"] = v.rolling(w, min_periods=w).std().fillna(0.0) / vma
        feats[f"CORR{w}"] = c.rolling(w, min_periods=w).corr(log_v).fillna(0.0)
        feats[f"CORD{w}"] = ret1.rolling(w, min_periods=w).corr(v_chg).fillna(0.0)

    out = pd.DataFrame(feats).replace([np.inf, -np.inf], 0.0).fillna(0.0)
    return out


_ML_WORKER_SCRIPT = r"""
import json, sys
import numpy as np
import lightgbm as lgb

payload = json.loads(sys.stdin.read())
X_train = np.array(payload["X_train"], dtype=np.float64)
y_train = np.array(payload["y_train"], dtype=np.float64)
X_pred = np.array(payload["X_pred"], dtype=np.float64)

model = lgb.LGBMRegressor(
    n_estimators=80,
    learning_rate=0.05,
    num_leaves=15,
    subsample_for_bin=200,
    min_child_samples=8,
    random_state=42,
    verbose=-1,
)
model.fit(X_train, y_train)
pred = float(model.predict(X_pred)[0])
importances = model.feature_importances_.tolist()
print(json.dumps({"ok": True, "pred": pred, "importances": importances}))
"""


class QlibAlphaEngine:
    """Walk-forward Qlib Alpha158 + isolated LightGBM predictor."""

    def __init__(self, horizon_bars: int = 3):
        self.horizon_bars = max(1, horizon_bars)
        self.repo_present = REPO_PATH.exists()

    def predict_alpha(
        self,
        symbol: str,
        candles: list[dict[str, Any]],
        use_isolated_lgbm: bool = True,
    ) -> QlibAlphaSignal:
        """Compute strictly out-of-sample Alpha Score [-1, +1] up to latest closed bar."""
        feats = compute_alpha158_factors(candles)
        if feats.empty or len(candles) < 60:
            return QlibAlphaSignal(
                symbol=symbol,
                alpha_score=0.0,
                expected_return_pct=0.0,
                confidence=0.2,
                model_backend="insufficient_history",
                feature_count=0,
                qlib_repo_present=self.repo_present,
            )

        closes = np.array([float(c["close"]) for c in candles], dtype=float)
        # Purged walk-forward training rows: only targets completely known at or before `len - 1`
        # Target at row t is (close[t + h] - close[t]) / close[t] ONLY for t <= len - 1 - h!
        warmup = 32
        last_trainable = len(candles) - 1 - self.horizon_bars
        if last_trainable <= warmup + 15:
            return QlibAlphaSignal(
                symbol=symbol,
                alpha_score=0.0,
                expected_return_pct=0.0,
                confidence=0.25,
                model_backend="warmup",
                feature_count=feats.shape[1],
                qlib_repo_present=self.repo_present,
            )

        X_train = feats.iloc[warmup : last_trainable + 1].to_numpy(dtype=float)
        y_train = (closes[warmup + self.horizon_bars : last_trainable + 1 + self.horizon_bars] - closes[warmup : last_trainable + 1]) / np.maximum(1e-9, closes[warmup : last_trainable + 1])
        X_pred = feats.iloc[[-1]].to_numpy(dtype=float)

        pred_ret: float | None = None
        backend = "qlib_alpha158_ridge"
        top_factors: dict[str, float] = {}

        if use_isolated_lgbm and ISOLATED_ML_PYTHON.exists():
            try:
                proc = subprocess.run(
                    [str(ISOLATED_ML_PYTHON), "-c", _ML_WORKER_SCRIPT],
                    input=json.dumps({
                        "X_train": X_train.tolist(),
                        "y_train": y_train.tolist(),
                        "X_pred": X_pred.tolist(),
                    }),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    timeout=12,
                )
                if proc.returncode == 0 and proc.stdout.strip():
                    out = json.loads(proc.stdout.strip())
                    if out.get("ok"):
                        pred_ret = float(out["pred"])
                        backend = "qlib_alpha158_lightgbm_isolated"
                        imps = out.get("importances") or []
                        cols = list(feats.columns)
                        ranked = sorted(zip(cols, imps), key=lambda x: x[1], reverse=True)[:5]
                        top_factors = {k: float(round(v, 3)) for k, v in ranked}
            except Exception:
                pred_ret = None

        if pred_ret is None:
            # Closed-form L2 regularized Ridge regression on standardized training window (causal!)
            mu = X_train.mean(axis=0)
            sd = np.where(X_train.std(axis=0) > 1e-8, X_train.std(axis=0), 1.0)
            Xn = (X_train - mu) / sd
            Xp = (X_pred - mu) / sd
            lam = 12.0
            I = np.eye(Xn.shape[1])
            w = np.linalg.solve(Xn.T @ Xn + lam * I, Xn.T @ y_train)
            pred_ret = float((Xp @ w)[0])
            cols = list(feats.columns)
            ranked = sorted(zip(cols, np.abs(w)), key=lambda x: x[1], reverse=True)[:5]
            top_factors = {k: float(round(float(v), 4)) for k, v in ranked}

        vol_scale = max(0.004, float(feats["STD20"].iloc[-1]) * np.sqrt(self.horizon_bars))
        z_signal = pred_ret / vol_scale
        alpha_score = float(np.tanh(z_signal))
        confidence = round(float(min(0.95, 0.35 + abs(alpha_score) * 0.55)), 3)

        return QlibAlphaSignal(
            symbol=symbol,
            alpha_score=round(alpha_score, 4),
            expected_return_pct=round(pred_ret * 100.0, 4),
            confidence=confidence,
            model_backend=backend,
            feature_count=int(feats.shape[1]),
            top_factors=top_factors,
            qlib_repo_present=self.repo_present,
        )
