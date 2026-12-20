"""Risk & Position Sizing Engine + Net-of-Cost Backtest & Calibration Evaluator.

Mathematical Specification
--------------------------
1. **Fractional Kelly Criterion:**
   Given calibrated directional win probability :math:`p` and reward-to-risk ratio :math:`b = u / d`:
   .. math::
       f^* = \\operatorname{clip}\\!\\left(\\lambda \\cdot \\frac{p \\cdot b - (1 - p)}{b},\\; 0,\\; f_{\\max}\\right)
   where :math:`\\lambda \\in [0.1, 0.25]` is the conservative Kelly fraction.

2. **Volatility Targeting:**
   Given causal bar volatility :math:`\\sigma_{\\text{bar}, t}` and annualization factor :math:`B_{\\text{year}}`:
   .. math::
       \\sigma_{\\text{ann}, t} = \\sigma_{\\text{bar}, t} \\sqrt{B_{\\text{year}}}, \\qquad
       w_{\\text{vol}, t} = \\min\\left(w_{\\max},\\; \\frac{\\sigma_{\\text{target}}}{\\max(\\sigma_{\\text{ann}, t},\\; \\sigma_{\\min})}\\right)
   Effective capital allocation weight: :math:`w_t = \\min(f_{\\max},\\; f^*_t \\cdot w_{\\text{vol}, t})`.

3. **Maximum Drawdown Circuit Breaker:**
   .. math::
       \\text{DD}_t = 1 - \\frac{E_t}{\\max_{s \\le t} E_s}
   New entries are tapered in :math:`[\\text{DD}_{\\text{warn}}, \\text{DD}_{\\text{halt}})`
   and strictly halted (:math:`w_t = 0`) when :math:`\\text{DD}_t \\ge \\text{DD}_{\\text{halt}}`.

4. **Net-of-Cost Backtest & Calibration Metrics:**
   - **Sharpe Ratio:** :math:`\\text{SR} = \\frac{\\bar{r}_{\\text{net}}}{\\sigma(r_{\\text{net}})} \\sqrt{B_{\\text{year}}}`
   - **Sortino Ratio:** :math:`\\text{SoR} = \\frac{\\bar{r}_{\\text{net}}}{\\sqrt{\\frac{1}{N}\\sum_t \\min(0, r_{\\text{net}, t})^2}} \\sqrt{B_{\\text{year}}}`
   - **Max Drawdown:** :math:`\\max_t \\text{DD}_t`
   - **Profit Factor:** :math:`\\frac{\\sum_{\\text{win}} \\text{PnL}_i}{|\\sum_{\\text{loss}} \\text{PnL}_i|}`
   - **Expectancy:** :math:`\\frac{1}{N_{\\text{trades}}} \\sum_i \\text{PnL}_i`
   - **Brier Score (Multiclass):** :math:`\\frac{1}{N} \\sum_t \\sum_{c \\in \\{-1,0,1\\}} (\\hat{p}_{t,c} - \\mathbb{I}(y_t=c))^2`
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Optional

import numpy as np
import pandas as pd

_EPS = 1e-12


@dataclass(frozen=True)
class BacktestConfig:
    """Risk sizing and net-of-cost execution simulation configuration."""

    initial_capital: float = 10_000.0
    round_trip_cost: float = 0.0008  # 0.08% (4 bps entry + 4 bps exit)
    kelly_lambda: float = 0.25       # Conservative fraction in [0.1, 0.25]
    max_position_weight: float = 1.0
    target_annual_vol: float = 0.25  # 25% annualized volatility target
    max_vol_leverage: float = 2.0
    bars_per_year: int = 35_040       # 15m 24/7 crypto (365 * 24 * 4)
    min_prob_threshold: float = 0.36
    upper_atr_mult: float = 2.0
    lower_atr_mult: float = 1.0
    max_holding_bars: int = 24
    max_drawdown_warn: float = 0.08
    max_drawdown_halt: float = 0.12
    require_positive_kelly: bool = True


@dataclass(frozen=True)
class BacktestMetrics:
    """Performance and probability calibration summary net of fees and slippage."""

    total_return: float
    sharpe_ratio: float
    sortino_ratio: float
    max_drawdown: float
    profit_factor: float
    expectancy: float
    win_rate: float
    n_trades: int
    total_cost_paid: float
    brier_score_multiclass: float
    brier_score_long: float
    brier_score_short: float
    circuit_breaker_trips: int


@dataclass
class BacktestResult:
    """Full net backtest output: metrics, equity curve, and trade ledger."""

    metrics: BacktestMetrics
    equity_curve: pd.DataFrame
    trades: pd.DataFrame


def fractional_kelly(
    win_prob: float,
    reward_to_risk: float,
    kelly_lambda: float = 0.25,
    max_fraction: float = 1.0,
) -> float:
    """Compute Fractional Kelly position size: f* = lambda * ((p * b - (1 - p)) / b)."""
    p = float(np.clip(win_prob, 0.0, 1.0))
    b = max(float(reward_to_risk), _EPS)
    raw_kelly = (p * b - (1.0 - p)) / b
    if raw_kelly <= 0.0:
        return 0.0
    return float(min(max_fraction, max(0.0, kelly_lambda * raw_kelly)))


def compute_vol_target_multiplier(
    bar_vol: float,
    target_annual_vol: float = 0.25,
    bars_per_year: int = 35_040,
    max_leverage: float = 2.0,
) -> float:
    """Scale position inversely with annualized realized volatility."""
    if not np.isfinite(bar_vol) or bar_vol <= _EPS:
        return 1.0
    ann_vol = float(bar_vol) * np.sqrt(max(1, bars_per_year))
    return float(np.clip(target_annual_vol / max(ann_vol, 1e-4), 0.1, max_leverage))


def drawdown_throttle(
    current_drawdown: float,
    warn_dd: float = 0.08,
    halt_dd: float = 0.12,
) -> float:
    """Return multiplier in [0, 1]; returns 0.0 once max_drawdown_halt is breached."""
    dd = max(0.0, float(current_drawdown))
    if dd >= halt_dd:
        return 0.0
    if dd <= warn_dd or halt_dd <= warn_dd:
        return 1.0
    return float((halt_dd - dd) / (halt_dd - warn_dd))


def compute_brier_scores(
    predictions: pd.DataFrame,
    labels: pd.DataFrame,
) -> Dict[str, float]:
    """Compute multiclass and directional Brier scores strictly on valid OOS rows."""
    p_s = predictions["p_short"].to_numpy(dtype=np.float64)
    p_n = predictions["p_neutral"].to_numpy(dtype=np.float64)
    p_l = predictions["p_long"].to_numpy(dtype=np.float64)
    y = labels["tb_label"].to_numpy(dtype=np.float64)

    mask = np.isfinite(p_s) & np.isfinite(p_n) & np.isfinite(p_l) & np.isfinite(y)
    if not np.any(mask):
        return {"multiclass": np.nan, "long": np.nan, "short": np.nan}

    y_m = y[mask]
    y_short = (y_m == -1).astype(np.float64)
    y_neut = (y_m == 0).astype(np.float64)
    y_long = (y_m == 1).astype(np.float64)

    bs_short = float(np.mean((p_s[mask] - y_short) ** 2))
    bs_neut = float(np.mean((p_n[mask] - y_neut) ** 2))
    bs_long = float(np.mean((p_l[mask] - y_long) ** 2))
    bs_multi = bs_short + bs_neut + bs_long
    return {"multiclass": bs_multi, "long": bs_long, "short": bs_short}


def run_net_backtest(
    df: pd.DataFrame,
    predictions: pd.DataFrame,
    atr_series: pd.Series,
    realized_vol_series: pd.Series,
    labels: Optional[pd.DataFrame] = None,
    config: Optional[BacktestConfig] = None,
) -> BacktestResult:
    """Simulate causal, non-overlapping barrier-managed trading net of round-trip costs."""
    cfg = config or BacktestConfig()
    n = len(df)

    h = df["high"].to_numpy(dtype=np.float64)
    lo = df["low"].to_numpy(dtype=np.float64)
    c = df["close"].to_numpy(dtype=np.float64)
    atr = atr_series.to_numpy(dtype=np.float64)
    rvol = realized_vol_series.to_numpy(dtype=np.float64)

    p_long = predictions["p_long"].to_numpy(dtype=np.float64)
    p_short = predictions["p_short"].to_numpy(dtype=np.float64)

    half_cost = 0.5 * float(cfg.round_trip_cost)
    b_ratio = float(cfg.upper_atr_mult) / max(float(cfg.lower_atr_mult), _EPS)

    equity = float(cfg.initial_capital)
    peak_equity = equity
    cb_halted = False
    cb_trips = 0

    equity_arr = np.full(n, equity, dtype=np.float64)
    dd_arr = np.zeros(n, dtype=np.float64)
    pos_weight_arr = np.zeros(n, dtype=np.float64)
    bar_ret_arr = np.zeros(n, dtype=np.float64)

    # Active trade state
    in_pos = False
    side = 0
    weight = 0.0
    entry_px = 0.0
    entry_idx = -1
    tp_px = 0.0
    sl_px = 0.0
    max_exit_idx = -1
    prev_mark_px = 0.0
    entry_equity = equity
    entry_cost_paid = 0.0
    total_cost_paid = 0.0

    trades: List[Dict[str, object]] = []

    for t in range(n):
        bar_pnl = 0.0
        exited_this_bar = False

        # 1. Manage open position on bar t (strictly t > entry_idx)
        if in_pos:
            hit_sl = (lo[t] <= sl_px) if side == 1 else (h[t] >= sl_px)
            hit_tp = (h[t] >= tp_px) if side == 1 else (lo[t] <= tp_px)
            hit_time = t >= max_exit_idx

            exit_px: Optional[float] = None
            exit_reason = ""
            # Conservative SL-first priority if both hit inside the same bar
            if hit_sl:
                exit_px = sl_px
                exit_reason = "STOP_LOSS"
            elif hit_tp:
                exit_px = tp_px
                exit_reason = "TAKE_PROFIT"
            elif hit_time:
                exit_px = c[t]
                exit_reason = "TIME_BARRIER"

            if exit_px is not None:
                gross_step = side * ((exit_px - prev_mark_px) / max(prev_mark_px, _EPS))
                gross_pnl = entry_equity * weight * gross_step
                exit_notional = entry_equity * weight * (exit_px / max(entry_px, _EPS))
                exit_cost = exit_notional * half_cost
                total_cost_paid += exit_cost
                bar_pnl = gross_pnl - exit_cost
                equity = max(_EPS, equity + bar_pnl)

                total_trade_gross = entry_equity * weight * side * ((exit_px - entry_px) / max(entry_px, _EPS))
                net_trade_pnl = total_trade_gross - entry_cost_paid - exit_cost

                trades.append(
                    {
                        "entry_idx": entry_idx,
                        "exit_idx": t,
                        "holding_bars": t - entry_idx,
                        "side": side,
                        "weight": weight,
                        "entry_price": entry_px,
                        "exit_price": exit_px,
                        "exit_reason": exit_reason,
                        "gross_pnl": total_trade_gross,
                        "cost_paid": entry_cost_paid + exit_cost,
                        "net_pnl": net_trade_pnl,
                        "net_return_on_equity": net_trade_pnl / max(entry_equity, _EPS),
                    }
                )
                in_pos = False
                side = 0
                weight = 0.0
                exited_this_bar = True
            else:
                gross_step = side * ((c[t] - prev_mark_px) / max(prev_mark_px, _EPS))
                bar_pnl = entry_equity * weight * gross_step
                equity = max(_EPS, equity + bar_pnl)
                prev_mark_px = c[t]

        # 2. Update drawdown and circuit breaker
        if equity > peak_equity:
            peak_equity = equity
        dd = 1.0 - equity / max(peak_equity, _EPS)
        if dd >= cfg.max_drawdown_halt and not cb_halted:
            cb_halted = True
            cb_trips += 1

        # 3. Evaluate new entry at close of bar t (no same-bar re-entry on exit bar)
        if (not in_pos) and (not exited_this_bar) and (not cb_halted) and t < n - 1:
            pl = p_long[t]
            ps = p_short[t]
            a = atr[t]
            if np.isfinite(pl) and np.isfinite(ps) and np.isfinite(a) and a > _EPS:
                cand_side = 0
                cand_prob = 0.0
                if pl >= ps and pl >= cfg.min_prob_threshold:
                    cand_side = 1
                    cand_prob = float(pl)
                elif ps > pl and ps >= cfg.min_prob_threshold:
                    cand_side = -1
                    cand_prob = float(ps)

                if cand_side != 0:
                    kelly_w = fractional_kelly(
                        win_prob=cand_prob,
                        reward_to_risk=b_ratio,
                        kelly_lambda=cfg.kelly_lambda,
                        max_fraction=cfg.max_position_weight,
                    )
                    if kelly_w > 0.0 or not cfg.require_positive_kelly:
                        base_w = kelly_w if kelly_w > 0.0 else cfg.kelly_lambda * 0.25
                        vol_mult = compute_vol_target_multiplier(
                            bar_vol=rvol[t],
                            target_annual_vol=cfg.target_annual_vol,
                            bars_per_year=cfg.bars_per_year,
                            max_leverage=cfg.max_vol_leverage,
                        )
                        dd_mult = drawdown_throttle(dd, cfg.max_drawdown_warn, cfg.max_drawdown_halt)
                        final_w = float(min(cfg.max_position_weight, base_w * vol_mult * dd_mult))

                        if final_w > 1e-4:
                            in_pos = True
                            side = cand_side
                            weight = final_w
                            entry_px = c[t]
                            prev_mark_px = c[t]
                            entry_idx = t
                            entry_equity = equity
                            max_exit_idx = min(n - 1, t + cfg.max_holding_bars)

                            if side == 1:
                                tp_px = entry_px + cfg.upper_atr_mult * a
                                sl_px = max(_EPS, entry_px - cfg.lower_atr_mult * a)
                            else:
                                tp_px = max(_EPS, entry_px - cfg.upper_atr_mult * a)
                                sl_px = entry_px + cfg.lower_atr_mult * a

                            entry_cost = entry_equity * weight * half_cost
                            entry_cost_paid = entry_cost
                            total_cost_paid += entry_cost
                            equity = max(_EPS, equity - entry_cost)
                            bar_pnl -= entry_cost

        equity_arr[t] = equity
        dd_arr[t] = 1.0 - equity / max(peak_equity, _EPS)
        pos_weight_arr[t] = side * weight if in_pos else 0.0
        prev_eq = equity_arr[t - 1] if t > 0 else cfg.initial_capital
        bar_ret_arr[t] = (equity_arr[t] - prev_eq) / max(prev_eq, _EPS)

    # Evaluate metrics only over active OOS evaluation span if OOS predictions exist
    oos_mask = np.isfinite(p_long) & np.isfinite(p_short)
    eval_rets = bar_ret_arr[oos_mask] if np.any(oos_mask) else bar_ret_arr

    ann_factor = np.sqrt(max(1, cfg.bars_per_year))
    mean_ret = float(np.mean(eval_rets)) if len(eval_rets) > 0 else 0.0
    std_ret = float(np.std(eval_rets, ddof=1)) if len(eval_rets) > 1 else 0.0
    sharpe = (mean_ret / std_ret) * ann_factor if std_ret > _EPS else 0.0

    downside_sq = np.minimum(0.0, eval_rets) ** 2
    downside_dev = float(np.sqrt(np.mean(downside_sq))) if len(eval_rets) > 0 else 0.0
    sortino = (mean_ret / downside_dev) * ann_factor if downside_dev > _EPS else 0.0

    max_dd = float(np.max(dd_arr)) if len(dd_arr) > 0 else 0.0
    total_return = (equity_arr[-1] / cfg.initial_capital) - 1.0 if n > 0 else 0.0

    trades_df = pd.DataFrame(trades)
    if len(trades_df) > 0:
        pnls = trades_df["net_pnl"].to_numpy(dtype=np.float64)
        gross_wins = float(np.sum(pnls[pnls > 0]))
        gross_losses = float(np.abs(np.sum(pnls[pnls < 0])))
        profit_factor = gross_wins / gross_losses if gross_losses > _EPS else (np.inf if gross_wins > 0 else 0.0)
        expectancy = float(np.mean(pnls))
        win_rate = float(np.mean(pnls > 0))
    else:
        profit_factor = 0.0
        expectancy = 0.0
        win_rate = 0.0

    brier = compute_brier_scores(predictions, labels) if labels is not None else {"multiclass": np.nan, "long": np.nan, "short": np.nan}

    metrics = BacktestMetrics(
        total_return=total_return,
        sharpe_ratio=float(sharpe),
        sortino_ratio=float(sortino),
        max_drawdown=max_dd,
        profit_factor=float(profit_factor),
        expectancy=expectancy,
        win_rate=win_rate,
        n_trades=len(trades_df),
        total_cost_paid=float(total_cost_paid),
        brier_score_multiclass=brier["multiclass"],
        brier_score_long=brier["long"],
        brier_score_short=brier["short"],
        circuit_breaker_trips=cb_trips,
    )

    eq_df = pd.DataFrame(
        {
            "equity": equity_arr,
            "drawdown": dd_arr,
            "position_weight": pos_weight_arr,
            "net_bar_return": bar_ret_arr,
        },
        index=df.index,
    )
    return BacktestResult(metrics=metrics, equity_curve=eq_df, trades=trades_df)
