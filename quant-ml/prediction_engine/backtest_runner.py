"""End-to-end Walk-Forward Backtest & Calibration Runner (OHLCV-Only).

Usage:
    python -m prediction_engine.backtest_runner --data ../../data/train_meta_candles.json
"""

from __future__ import annotations

import argparse
import json
from dataclasses import asdict
from pathlib import Path
from typing import Any, Dict

import numpy as np
import pandas as pd

from .market_structure import MarketStructureConfig
from .ml_pipeline import EngineConfig, run_walk_forward_pipeline
from .quant_features import QuantFeatureConfig, compute_quant_features
from .risk_sizing import BacktestConfig, run_net_backtest


def load_candles_json(path: Path) -> pd.DataFrame:
    """Load OHLCV JSON array (e.g. data/train_meta_candles.json) into canonical DataFrame."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    df = pd.DataFrame(raw)
    if "timestamp" in df.columns:
        df["timestamp"] = pd.to_datetime(df["timestamp"], unit="ms", utc=True)
    return df


def generate_synthetic_ohlcv(n: int = 1200, seed: int = 42) -> pd.DataFrame:
    """Generate multi-regime OHLCV bars for offline validation when no JSON file is supplied."""
    rng = np.random.default_rng(seed)
    ts = pd.date_range("2025-01-01", periods=n, freq="15min", tz="UTC")
    closes = np.empty(n, dtype=np.float64)
    opens = np.empty(n, dtype=np.float64)
    highs = np.empty(n, dtype=np.float64)
    lows = np.empty(n, dtype=np.float64)
    vols = np.empty(n, dtype=np.float64)

    px = 70000.0
    for i in range(n):
        regime_drift = 0.0007 * np.sin(i / 45.0) + (0.0003 if (i // 250) % 2 == 0 else -0.0003)
        shock = float(rng.normal(0.0, 0.0032))
        o = px
        c = max(100.0, o * np.exp(regime_drift + shock))
        wick_up = abs(float(rng.normal(0.0014, 0.0007))) * max(o, c)
        wick_dn = abs(float(rng.normal(0.0014, 0.0007))) * min(o, c)
        h = max(o, c) + wick_up
        lo = max(10.0, min(o, c) - wick_dn)
        v = float(150.0 + abs(shock) * 45000.0 + rng.uniform(0.0, 80.0))

        opens[i], highs[i], lows[i], closes[i], vols[i] = o, h, lo, c, v
        px = c

    return pd.DataFrame(
        {
            "timestamp": ts,
            "open": opens,
            "high": highs,
            "low": lows,
            "close": closes,
            "volume": vols,
        }
    )


def run_evaluation(df: pd.DataFrame, cfg: EngineConfig) -> Dict[str, Any]:
    """Run Walk-Forward ML Pipeline + Net Backtest and return metrics summary."""
    ml_res = run_walk_forward_pipeline(df, cfg)
    qf_df = compute_quant_features(df, cfg.quant_features)
    atr_s = ml_res.features["atr_pct"] * df["close"].astype(float)

    bt_cfg = BacktestConfig(
        round_trip_cost=cfg.round_trip_cost,
        upper_atr_mult=cfg.triple_barrier.upper_atr_mult,
        lower_atr_mult=cfg.triple_barrier.lower_atr_mult,
        max_holding_bars=cfg.triple_barrier.max_holding_bars,
    )
    bt_res = run_net_backtest(
        df=df,
        predictions=ml_res.predictions,
        atr_series=atr_s,
        realized_vol_series=qf_df["realized_vol"],
        labels=ml_res.labels,
        config=bt_cfg,
    )
    return {
        "asset": cfg.asset,
        "ltf_timeframe": cfg.market_structure.ltf_timeframe,
        "htf_timeframe": cfg.market_structure.htf_timeframe,
        "n_bars": len(df),
        "n_features": len(ml_res.feature_names),
        "n_folds": len(ml_res.folds),
        "metrics": asdict(bt_res.metrics),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run zero-lookahead ML trading engine evaluation.")
    parser.add_argument("--data", type=str, default="", help="Path to OHLCV JSON candles file.")
    parser.add_argument("--asset", type=str, default="BTC/USDT")
    parser.add_argument("--ltf", type=str, default="15m")
    parser.add_argument("--htf", type=str, default="4h")
    parser.add_argument("--cost", type=float, default=0.0008, help="Round-trip cost fraction (0.0008 = 0.08%%).")
    args = parser.parse_args()

    if args.data and Path(args.data).exists():
        df = load_candles_json(Path(args.data))
    else:
        df = generate_synthetic_ohlcv(1200)

    cfg = EngineConfig(
        asset=args.asset,
        round_trip_cost=args.cost,
        market_structure=MarketStructureConfig(ltf_timeframe=args.ltf, htf_timeframe=args.htf),
        quant_features=QuantFeatureConfig(),
        min_train_bars=min(240, max(80, len(df) // 3)),
    )
    summary = run_evaluation(df, cfg)
    print(json.dumps(summary, indent=2, default=str))


if __name__ == "__main__":
    main()
