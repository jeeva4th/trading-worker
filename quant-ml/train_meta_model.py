import argparse
import json
import os
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Tuple

import joblib
import numpy as np
import pandas as pd
from lightgbm import LGBMClassifier
from sklearn.metrics import precision_score, recall_score

try:
    from hmmlearn.hmm import GaussianHMM
    HAS_HMMLEARN = True
except Exception:
    HAS_HMMLEARN = False

try:
    import shap
    HAS_SHAP = True
except Exception:
    HAS_SHAP = False


FEATURE_COLS = [
    "distToVwapAtr",
    "distToPocAtr",
    "distToVahAtr",
    "distToValAtr",
    "fvgSizeAtr",
    "sweepWickRatio",
    "bodyDisplacementRatio",
    "cvdDeltaSlope",
    "imbalanceRatio",
    "absorptionFlag",
    "spreadBps",
    "atrPercentile100",
    "realizedVolRatio",
    "kaufmanEfficiencyRatio",
    "sessionCode",
    "minutesToHighImpactNews",
]

REGIME_NAMES = {0: "TREND", 1: "CHOP", 2: "WHIPLASH"}


class FallbackGaussianHMM:
    """Deterministic 3-state centroid/covariance fallback if hmmlearn C++ wheel is unavailable."""
    def __init__(self, n_components: int = 3):
        self.n_components = n_components
        self.means_ = None

    def fit(self, X: np.ndarray):
        # Quantile-based initialization on efficiency & vol
        q_vol = np.quantile(X[:, 0], [0.33, 0.67])
        q_er = np.quantile(X[:, 1], [0.33, 0.67])
        self.means_ = np.array([
            [q_vol[0], q_er[1], 0.5],  # TREND
            [q_vol[0], q_er[0], 0.3],  # CHOP
            [q_vol[1], q_er[0], 0.8],  # WHIPLASH
        ])
        return self

    def predict(self, X: np.ndarray) -> np.ndarray:
        dists = np.linalg.norm(X[:, None, :] - self.means_[None, :, :], axis=2)
        return np.argmin(dists, axis=1)


def load_events(events_path: str) -> pd.DataFrame:
    p = Path(events_path)
    if not p.exists():
        return pd.DataFrame()
    if p.suffix == ".db":
        conn = sqlite3.connect(str(p))
        df = pd.read_sql_query("SELECT * FROM setup_events ORDER BY timestamp ASC", conn)
        conn.close()
        return df
    if p.suffix == ".parquet":
        return pd.read_parquet(str(p))
    rows = []
    with open(p, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return pd.DataFrame(rows)


def apply_triple_barrier(
    events_df: pd.DataFrame,
    candles: List[Dict[str, Any]],
    fee_bps: float = 4.0,
    slip_bps: float = 2.0,
    max_hold_bars: int = 16,
) -> pd.DataFrame:
    if events_df.empty or not candles:
        return pd.DataFrame()

    ts_to_idx = {int(c["timestamp"]): i for i, c in enumerate(candles)}
    cost_frac = (fee_bps * 2.0 + slip_bps * 2.0) / 10000.0

    labeled_rows = []
    for _, row in events_df.iterrows():
        ts = int(row["timestamp"])
        t_idx = ts_to_idx.get(ts)
        if t_idx is None or t_idx >= len(candles) - 1:
            continue

        entry = float(row["entryPrice"])
        sl = float(row["stopLoss"])
        tp = float(row["takeProfit"])
        side = str(row["side"]).upper()
        risk_dist = max(1e-8, abs(entry - sl))

        if side == "BUY":
            upper = tp - entry * cost_frac
            lower = sl + entry * cost_frac * 0.5
        else:
            upper = tp + entry * cost_frac
            lower = sl - entry * cost_frac * 0.5

        end_idx = min(len(candles) - 1, t_idx + max_hold_bars)
        label = 0
        exit_idx = end_idx
        net_r = 0.0

        for k in range(t_idx + 1, end_idx + 1):
            bar = candles[k]
            hi = float(bar["high"])
            lo = float(bar["low"])
            cl = float(bar["close"])

            if side == "BUY":
                if lo <= lower:
                    label = 0
                    exit_idx = k
                    net_r = -1.0
                    break
                if hi >= upper:
                    label = 1
                    exit_idx = k
                    net_r = max(0.1, (upper - entry) / risk_dist)
                    break
            else:
                if hi >= lower:
                    label = 0
                    exit_idx = k
                    net_r = -1.0
                    break
                if lo <= upper:
                    label = 1
                    exit_idx = k
                    net_r = max(0.1, (entry - upper) / risk_dist)
                    break

            if k == end_idx:
                raw_move = (cl - entry) if side == "BUY" else (entry - cl)
                net_move = raw_move - entry * cost_frac
                net_r = net_move / risk_dist
                label = 0  # Strictly 1 ONLY if Upper Barrier hit first

        rec = row.to_dict()
        rec["t_idx"] = t_idx
        rec["exit_idx"] = exit_idx
        rec["label"] = int(label)
        rec["net_r"] = float(round(net_r, 4))
        labeled_rows.append(rec)

    return pd.DataFrame(labeled_rows)


def fit_hmm_regime_map(X_hmm: np.ndarray):
    if HAS_HMMLEARN and len(X_hmm) >= 30:
        hmm = GaussianHMM(n_components=3, covariance_type="diag", n_iter=100, random_state=42)
        hmm.fit(X_hmm)
    else:
        hmm = FallbackGaussianHMM(n_components=3).fit(X_hmm)

    means = hmm.means_
    # Score each state: higher kaufmanER (col 1) & moderate vol (col 0) => TREND; highest vol => WHIPLASH; else CHOP
    vol_scores = means[:, 0]
    er_scores = means[:, 1]
    whiplash_state = int(np.argmax(vol_scores))
    remaining = [s for s in range(3) if s != whiplash_state]
    trend_state = max(remaining, key=lambda s: er_scores[s])
    chop_state = [s for s in remaining if s != trend_state][0]

    mapping = {trend_state: 0, chop_state: 1, whiplash_state: 2}
    return hmm, mapping


def compute_perf_metrics(net_rs: np.ndarray) -> Dict[str, Any]:
    if len(net_rs) == 0:
        return {"trades": 0, "winRate": 0.0, "profitFactor": 0.0, "maxDrawdownPct": 0.0, "expectancyR": 0.0}
    wins = net_rs[net_rs > 0]
    losses = net_rs[net_rs <= 0]
    win_rate = float(len(wins) / len(net_rs) * 100.0)
    gross_win = float(np.sum(wins)) if len(wins) > 0 else 0.0
    gross_loss = float(np.abs(np.sum(losses))) if len(losses) > 0 else 0.0
    pf = gross_win / gross_loss if gross_loss > 1e-9 else (99.0 if gross_win > 0 else 0.0)

    # Simulate 0.5% risk per trade equity curve for MaxDD
    equity = 10000.0
    peak = equity
    max_dd = 0.0
    for r in net_rs:
        equity *= (1.0 + 0.005 * float(r))
        if equity > peak:
            peak = equity
        dd = (peak - equity) / peak * 100.0
        if dd > max_dd:
            max_dd = dd

    return {
        "trades": int(len(net_rs)),
        "winRate": round(win_rate, 2),
        "profitFactor": round(min(99.0, pf), 2),
        "maxDrawdownPct": round(max_dd, 2),
        "expectancyR": round(float(np.mean(net_rs)), 3),
    }


def train_pipeline(args) -> Dict[str, Any]:
    with open(args.candles, "r", encoding="utf-8") as f:
        candles = json.load(f)
    events_df = load_events(args.events)
    df = apply_triple_barrier(events_df, candles, args.fee_bps, args.slip_bps, args.max_hold)

    if len(df) < 30:
        raise ValueError(f"Insufficient labeled setup events ({len(df)} < 30) to train Purged CV LightGBM.")

    df = df.sort_values("t_idx").reset_index(drop=True)

    # Split: 75% Train+Calib (Purged CV), 25% strictly unseen Out-Of-Sample Holdout
    oos_split = max(20, int(len(df) * 0.75))
    train_df = df.iloc[:oos_split].copy().reset_index(drop=True)
    oos_df = df.iloc[oos_split:].copy().reset_index(drop=True)

    # Fit HMM strictly on train_df (zero future leakage)
    hmm_cols = ["realizedVolRatio", "kaufmanEfficiencyRatio", "atrPercentile100"]
    X_hmm_train = train_df[hmm_cols].to_numpy(dtype=float, copy=True)
    X_hmm_train[:, 2] = X_hmm_train[:, 2] / 100.0
    hmm, regime_map = fit_hmm_regime_map(X_hmm_train)

    X_hmm_oos = oos_df[hmm_cols].to_numpy(dtype=float, copy=True)
    X_hmm_oos[:, 2] = X_hmm_oos[:, 2] / 100.0

    train_df["hmmState"] = [regime_map[int(s)] for s in hmm.predict(X_hmm_train)]
    oos_df["hmmState"] = [regime_map[int(s)] for s in hmm.predict(X_hmm_oos)]

    all_features = FEATURE_COLS + ["hmmState"]

    # Purged & Embargoed 4-Fold Time-Series CV on train_df
    n_folds = 4
    fold_size = max(5, len(train_df) // n_folds)
    embargo = args.max_hold
    cv_probs = np.zeros(len(train_df))
    cv_mask = np.zeros(len(train_df), dtype=bool)

    for fold in range(n_folds):
        val_start = fold * fold_size
        val_end = len(train_df) if fold == n_folds - 1 else (fold + 1) * fold_size
        val_min_t = int(train_df.iloc[val_start]["t_idx"])
        val_max_t = int(train_df.iloc[val_end - 1]["exit_idx"])

        # Purge overlapping trade intervals + embargo after validation fold
        keep_train = []
        for idx in range(len(train_df)):
            if val_start <= idx < val_end:
                continue
            tr_t = int(train_df.iloc[idx]["t_idx"])
            tr_exit = int(train_df.iloc[idx]["exit_idx"])
            overlaps = not (tr_exit < val_min_t or tr_t > val_max_t + embargo)
            if not overlaps:
                keep_train.append(idx)

        if len(keep_train) < 10 or len(np.unique(train_df.iloc[keep_train]["label"])) < 2:
            continue

        clf = LGBMClassifier(
            n_estimators=120,
            learning_rate=0.05,
            max_depth=4,
            num_leaves=15,
            min_child_samples=8,
            reg_alpha=1.0,
            reg_lambda=2.0,
            random_state=42,
            verbose=-1,
        )
        clf.fit(train_df.iloc[keep_train][all_features], train_df.iloc[keep_train]["label"])
        cv_probs[val_start:val_end] = clf.predict_proba(train_df.iloc[val_start:val_end][all_features])[:, 1]
        cv_mask[val_start:val_end] = True

    # Calibration split (last 20% of train_df) for Conformal Prediction
    cal_split = max(10, int(len(train_df) * 0.8))
    fit_sub = train_df.iloc[:cal_split]
    cal_sub = train_df.iloc[cal_split:]

    final_model = LGBMClassifier(
        n_estimators=120,
        learning_rate=0.05,
        max_depth=4,
        num_leaves=15,
        min_child_samples=8,
        reg_alpha=1.0,
        reg_lambda=2.0,
        random_state=42,
        verbose=-1,
    )
    if len(np.unique(fit_sub["label"])) >= 2:
        final_model.fit(fit_sub[all_features], fit_sub["label"])
        cal_probs = final_model.predict_proba(cal_sub[all_features])[:, 1]
    else:
        final_model.fit(train_df[all_features], train_df["label"])
        cal_probs = final_model.predict_proba(cal_sub[all_features])[:, 1]

    cal_y = cal_sub["label"].values
    nonconf = np.where(cal_y == 1, 1.0 - cal_probs, cal_probs)
    conformal_q = float(np.quantile(nonconf, 0.85)) if len(nonconf) > 0 else 0.45

    # Refit on full train_df for deployment
    if len(np.unique(train_df["label"])) >= 2:
        final_model.fit(train_df[all_features], train_df["label"])

    # Tune probability threshold on Purged CV probabilities (bounded in [0.52, args.threshold])
    prob_threshold = float(args.threshold)
    if np.any(cv_mask):
        valid_cv_p = cv_probs[cv_mask]
        valid_cv_r = train_df.loc[cv_mask, "net_r"].values
        best_th = prob_threshold
        best_pf = -1.0
        for th in [0.52, 0.55, 0.58, 0.60, float(args.threshold)]:
            m = valid_cv_p >= th
            if np.sum(m) >= max(5, int(len(valid_cv_p) * 0.2)):
                met = compute_perf_metrics(valid_cv_r[m])
                if met["profitFactor"] > best_pf:
                    best_pf = met["profitFactor"]
                    best_th = th
        prob_threshold = best_th

    # Evaluate OOS
    oos_probs = final_model.predict_proba(oos_df[all_features])[:, 1]
    oos_margin = np.abs(2.0 * oos_probs - 1.0)
    oos_conformal_unc = np.clip(1.0 - oos_margin * (1.0 - 0.3 * conformal_q), 0.0, 1.0)
    max_unc = float(args.max_uncertainty)

    ml_mask = (oos_probs >= prob_threshold) & (oos_conformal_unc <= max_unc) & (oos_df["hmmState"].values != 2)

    baseline_metrics = compute_perf_metrics(oos_df["net_r"].values)
    ml_metrics = compute_perf_metrics(oos_df["net_r"].values[ml_mask])

    y_true = oos_df["label"].values
    y_pred = (ml_mask).astype(int)
    prec = float(precision_score(y_true, y_pred, zero_division=0))
    rec = float(recall_score(y_true, y_pred, zero_division=0))

    # SHAP Top-10 Feature Importances
    shap_top10 = []
    if HAS_SHAP:
        try:
            explainer = shap.TreeExplainer(final_model)
            sv = explainer.shap_values(oos_df[all_features])
            if isinstance(sv, list):
                sv = sv[1]
            mean_abs = np.mean(np.abs(sv), axis=0)
            order = np.argsort(mean_abs)[::-1][:10]
            shap_top10 = [{"feature": all_features[i], "importance": round(float(mean_abs[i]), 4)} for i in order]
        except Exception:
            pass
    if not shap_top10:
        imp = final_model.feature_importances_
        order = np.argsort(imp)[::-1][:10]
        shap_top10 = [{"feature": all_features[i], "importance": round(float(imp[i]), 4)} for i in order]

    # Save versioned artifacts
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    version = time.strftime("%Y%m%d_%H%M%S")
    bundle = {
        "version": version,
        "symbol": args.symbol,
        "timeframe": args.timeframe,
        "features": all_features,
        "model": final_model,
        "hmm": hmm,
        "regime_map": regime_map,
        "conformal_q": conformal_q,
        "prob_threshold": prob_threshold,
        "max_uncertainty": max_unc,
        "shap_top10": shap_top10,
    }
    latest_path = out_dir / "meta_model_latest.joblib"
    version_path = out_dir / f"meta_model_{version}.joblib"
    joblib.dump(bundle, latest_path)
    joblib.dump(bundle, version_path)

    return {
        "version": version,
        "modelPath": str(latest_path),
        "totalEvents": int(len(df)),
        "trainEvents": int(len(train_df)),
        "oosEvents": int(len(oos_df)),
        "oosPrecision": round(prec, 4),
        "oosRecall": round(rec, 4),
        "conformalQ": round(conformal_q, 4),
        "probThreshold": prob_threshold,
        "baseline": baseline_metrics,
        "metaFiltered": ml_metrics,
        "shapTop10": shap_top10,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--candles", required=True)
    parser.add_argument("--events", required=True)
    parser.add_argument("--symbol", default="BTC/USDT")
    parser.add_argument("--timeframe", default="1h")
    parser.add_argument("--fee-bps", type=float, default=4.0)
    parser.add_argument("--slip-bps", type=float, default=2.0)
    parser.add_argument("--max-hold", type=int, default=16)
    parser.add_argument("--threshold", type=float, default=0.62)
    parser.add_argument("--max-uncertainty", type=float, default=0.88)
    parser.add_argument("--out-dir", default=str(Path(__file__).resolve().parent / "models"))
    args = parser.parse_args()

    result = train_pipeline(args)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
