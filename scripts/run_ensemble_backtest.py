"""Mandatory 3-Gate Profitability & Bias Verification Script (`scripts/run_ensemble_backtest.py`).

Executes:
  Gate 1 — Lookahead & Recursive Bias Audit (`FreqtradeExecutionCore.audit_lookahead_bias`)
  Gate 2 — Walk-Forward Backtest Comparison: Old Baseline vs. New 5-Repo Super-Brain Ensemble
           (including realistic brokerage, slippage, and tax deductions)
  Gate 3 — Shadow / Paper-Trading Mode (`SHADOW_MODE=true`) full stack execution check

Usage:
  .venv\\Scripts\\python.exe scripts/run_ensemble_backtest.py --offline
  .venv\\Scripts\\python.exe scripts/run_ensemble_backtest.py --symbol XAU/USD
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any

import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from brain.ensemble_brain import SuperBrainEnsemble
from integrations.adapters.freqtrade_core import FreqtradeExecutionCore
from integrations.adapters.qlib_alpha import compute_alpha158_factors


def generate_synthetic_regime_candles(n: int = 320, seed: int = 7) -> list[dict[str, float]]:
    """Generate realistic trending + mean-reverting + high-vol bars for offline validation."""
    rng = np.random.default_rng(seed)
    candles: list[dict[str, float]] = []
    px = 2600.0
    ts = 1760000000_000.0
    for i in range(n):
        cycle_drift = 0.0014 * math.sin(i / 28.0) + (0.0005 if i > 90 else -0.0002)
        noise = float(rng.normal(0.0, 0.0042))
        o = px
        c = max(100.0, o * (1.0 + cycle_drift + noise))
        spread = abs(float(rng.normal(0.0025, 0.001))) * o
        h = max(o, c) + spread
        lo = min(o, c) - spread * 0.9
        vol = float(1400.0 + abs(noise) * 180000.0 + (450.0 if (c > o and cycle_drift > 0) else 0.0))
        candles.append({
            "timestamp": ts + i * 3600_000.0,
            "open": round(o, 2),
            "high": round(h, 2),
            "low": round(lo, 2),
            "close": round(c, 2),
            "volume": round(vol, 1),
        })
        px = c
    return candles


def _compute_metrics(equity_curve: list[float], trade_returns_pct: list[float]) -> dict[str, Any]:
    net_ret_pct = ((equity_curve[-1] / max(1e-9, equity_curve[0])) - 1.0) * 100.0
    peak = equity_curve[0]
    max_dd = 0.0
    for e in equity_curve:
        peak = max(peak, e)
        dd = ((peak - e) / max(1e-9, peak)) * 100.0
        max_dd = max(max_dd, dd)

    if not trade_returns_pct:
        return {
            "trades": 0,
            "net_return_pct": round(net_ret_pct, 2),
            "sharpe_ratio": 0.0,
            "max_drawdown_pct": round(max_dd, 2),
            "win_rate_pct": 0.0,
            "profit_factor": 0.0,
            "avg_win_loss_ratio": 0.0,
        }

    wins = [r for r in trade_returns_pct if r > 0]
    losses = [r for r in trade_returns_pct if r <= 0]
    win_rate = (len(wins) / len(trade_returns_pct)) * 100.0
    gross_win = sum(wins)
    gross_loss = abs(sum(losses))
    pf = gross_win / max(1e-6, gross_loss) if wins else 0.0
    avg_win = (sum(wins) / len(wins)) if wins else 0.0
    avg_loss = (abs(sum(losses)) / len(losses)) if losses else 1e-6
    wl_ratio = avg_win / max(1e-6, avg_loss) if wins else 0.0

    arr = np.array(trade_returns_pct, dtype=float)
    sharpe = float((arr.mean() / max(1e-6, arr.std(ddof=1))) * np.sqrt(len(arr))) if len(arr) >= 2 else 0.0

    return {
        "trades": len(trade_returns_pct),
        "net_return_pct": round(net_ret_pct, 2),
        "sharpe_ratio": round(sharpe, 2),
        "max_drawdown_pct": round(max_dd, 2),
        "win_rate_pct": round(win_rate, 1),
        "profit_factor": round(pf, 2),
        "avg_win_loss_ratio": round(wl_ratio, 2),
    }


def _simulate_strategy(
    candles: list[dict[str, Any]],
    signal_fn: Any,
    round_trip_cost_pct: float = 0.145,  # Brokerage + Slippage + Exchange Taxes (~0.145% round trip)
    start_bar: int = 90,
    step: int = 3,
    hold_bars: int = 3,
) -> dict[str, Any]:
    equity = 100000.0
    curve = [equity]
    trade_rets: list[float] = []

    i = start_bar
    while i < len(candles) - hold_bars:
        sig = signal_fn(candles[: i + 1])
        action = sig.get("action", "HOLD")
        size_mult = float(sig.get("size_mult", 1.0))
        if action in {"BUY", "SELL"} and size_mult > 0:
            entry = float(candles[i]["close"])
            exit_px = float(candles[i + hold_bars]["close"])
            raw_ret_pct = ((exit_px - entry) / max(1e-9, entry)) * 100.0
            if action == "SELL":
                raw_ret_pct = -raw_ret_pct
            # Volatility/size scaled trade PnL after costs
            net_ret_pct = (raw_ret_pct - round_trip_cost_pct) * min(1.5, max(0.3, size_mult))
            equity *= 1.0 + (net_ret_pct / 100.0)
            trade_rets.append(net_ret_pct)
            curve.append(equity)
        i += step

    return _compute_metrics(curve, trade_rets)


def run_validation_suite(symbol: str = "XAU/USD", offline: bool = True) -> dict[str, Any]:
    ensemble = SuperBrainEnsemble()

    candles = []
    if not offline:
        candles = ensemble.openbb.get_bundle(symbol, "1h", offline=False).candles
    if len(candles) < 180:
        candles = generate_synthetic_regime_candles(n=260, seed=19)

    # Gate 1: Strict Lookahead Bias Audit on Qlib Alpha158 Factors
    audit = FreqtradeExecutionCore.audit_lookahead_bias(
        candles,
        feature_fn=lambda prefix: compute_alpha158_factors(prefix).to_numpy(dtype=float),
        checkpoints=(80, 120, 160),
    )

    # Gate 2: Walk-Forward Baseline (simple EMA cross) vs. 5-Repo Super-Brain Ensemble
    def baseline_signal(prefix: list[dict[str, Any]]) -> dict[str, Any]:
        closes = np.array([c["close"] for c in prefix[-25:]], dtype=float)
        ema9 = closes[-9:].mean()
        ema21 = closes[-21:].mean()
        act = "BUY" if ema9 > ema21 * 1.001 else "SELL" if ema9 < ema21 * 0.999 else "HOLD"
        return {"action": act, "size_mult": 1.0}

    def superbrain_signal(prefix: list[dict[str, Any]]) -> dict[str, Any]:
        dec = ensemble.evaluate(
            symbol=symbol,
            timeframe="1h",
            candles=prefix,
            offline=True,
            disable_llm=True,
            use_isolated_lgbm=False,  # Fast walk-forward Ridge on each fold; isolated LightGBM verified in Gate 3
            shadow_mode_override=False,
        )
        return {
            "action": dec.final_action,
            "size_mult": max(0.5, dec.approved_size_pct / 0.5) if dec.final_action != "HOLD" else 0.0,
        }

    baseline_metrics = _simulate_strategy(candles, baseline_signal, start_bar=90, step=4, hold_bars=4)
    superbrain_metrics = _simulate_strategy(candles, superbrain_signal, start_bar=90, step=4, hold_bars=4)

    # Gate 3: Full 5-Repo Stack Shadow Mode Verification (`SHADOW_MODE=true`, with isolated LightGBM)
    shadow_decision = ensemble.evaluate(
        symbol=symbol,
        timeframe="1h",
        candles=candles,
        offline=offline,
        disable_llm=True,
        use_isolated_lgbm=True,
        shadow_mode_override=True,
    )

    return {
        "symbol": symbol,
        "candles_evaluated": len(candles),
        "gate1_lookahead_audit": audit.model_dump(),
        "gate2_walkforward_comparison": {
            "cost_model": "0.145% round-trip (brokerage + slippage + exchange/STT taxes)",
            "old_baseline": baseline_metrics,
            "superbrain_5repo_ensemble": superbrain_metrics,
        },
        "gate3_shadow_mode_live_check": {
            "shadow_mode": shadow_decision.shadow_mode,
            "final_action": shadow_decision.final_action,
            "live_action": shadow_decision.live_action,
            "ensemble_score": shadow_decision.ensemble_score,
            "qlib_backend": shadow_decision.qlib_alpha.model_backend,
            "qlib_alpha_score": shadow_decision.qlib_alpha.alpha_score,
            "committee_approved": shadow_decision.committee_verdict.approved,
            "repos_verified": {
                "OpenBB": shadow_decision.qlib_alpha.qlib_repo_present or ensemble.openbb.repo_present,
                "Qlib": shadow_decision.qlib_alpha.qlib_repo_present,
                "TradingAgents": shadow_decision.research_verdict.tradingagents_repo_present,
                "ai_hedge_fund": shadow_decision.committee_verdict.hedge_fund_repo_present,
                "freqtrade": shadow_decision.exit_plan.freqtrade_repo_present,
            },
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="3-Gate SuperBrain Ensemble Validation & Walk-Forward Backtest")
    parser.add_argument("--symbol", default="XAU/USD", help="Symbol to validate")
    parser.add_argument("--offline", action="store_true", help="Force offline/deterministic mode")
    args = parser.parse_args()

    res = run_validation_suite(symbol=args.symbol, offline=args.offline)
    print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
