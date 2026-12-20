"""Quantitative & Predictive Time-Series Mathematics (Zero Lookahead, OHLCV-Only).

Mathematical Specification
--------------------------
All features at bar :math:`t` are strictly causal functions of
:math:`\\{(O_s, H_s, L_s, C_s, V_s)\\}_{s=0}^{t}`:

1. **Multi-Horizon Log Returns:**
   .. math::
       r(t, n) = \\ln\\left(\\frac{C_t}{C_{t-n}}\\right), \\quad n \\in \\{1, 3, 5, 10, 20, 60\\}

2. **Realized Volatility & Garman-Klass OHLC Volatility Estimator:**
   .. math::
       \\sigma_{\\text{RV}, t}^{(W)} = \\sqrt{\\frac{1}{W - 1} \\sum_{i=t-W+1}^{t} \\left(r_{i,1} - \\bar{r}_{t,W}\\right)^2}
   .. math::
       \\sigma_{\\text{GK}, t}^2 = \\frac{1}{2}\\left(\\ln\\frac{H_t}{L_t}\\right)^2
       - (2\\ln 2 - 1)\\left(\\ln\\frac{C_t}{O_t}\\right)^2, \\qquad
       \\hat{\\sigma}_{\\text{GK}, t}^{(W)} = \\sqrt{\\max\\left(0,\\; \\frac{1}{W}\\sum_{i=t-W+1}^{t} \\sigma_{\\text{GK}, i}^2\\right)}

3. **Rolling Z-Score Normalization (Window :math:`W`):**
   .. math::
       z_t(x) = \\frac{x_t - \\mu_{t-W+1:t}(x)}{\\sigma_{t-W+1:t}(x) + \\epsilon}

4. **1D Constant-Velocity Kalman Filter (on :math:`y_t = \\ln C_t`):**
   State :math:`x_t = [p_t,\\; v_t]^\\top`, transition :math:`F = \\begin{bmatrix} 1 & 1 \\\\ 0 & \\phi \\end{bmatrix}`,
   observation :math:`H = [1,\\; 0]`:
   .. math::
       \\hat{x}_{t|t-1} = F\\hat{x}_{t-1|t-1}, \\quad P_{t|t-1} = F P_{t-1|t-1} F^\\top + Q
   .. math::
       \\nu_t = y_t - H\\hat{x}_{t|t-1}, \\quad S_t = H P_{t|t-1} H^\\top + R, \\quad
       K_t = P_{t|t-1} H^\\top S_t^{-1}
   .. math::
       \\hat{x}_{t|t} = \\hat{x}_{t|t-1} + K_t \\nu_t, \\quad P_{t|t} = (I - K_t H) P_{t|t-1}
   Outputs scale-invariant velocity :math:`v_{t|t}` and standardized innovation residual :math:`\\nu_t / \\sqrt{S_t}`.

5. **Rolling Hurst Exponent (:math:`H_t`, Generalized Diffusion Scaling):**
   For lags :math:`\\tau \\in \\mathcal{T} = \\{2, 4, 8, 16\\}` inside causal window :math:`W_H`:
   .. math::
       v_t(\\tau) = \\frac{1}{W_H - \\tau} \\sum_{j=t-W_H+1+\\tau}^{t} \\bigl(\\ln C_j - \\ln C_{j-\\tau}\\bigr)^2 \\propto \\tau^{2H_t}
   .. math::
       \\hat{H}_t = \\operatorname{clip}\\!\\left(\\frac{1}{2}\\,\\text{slope}\\bigl(\\ln v_t(\\tau) \\text{ vs } \\ln\\tau\\bigr),\\; 0,\\; 1\\right)
   Regime: :math:`+1` if :math:`H_t > 0.55` (trending), :math:`-1` if :math:`H_t < 0.45` (mean-reverting), :math:`0` (random walk).

6. **Volume-Weighted Momentum & Efficiency:**
   .. math::
       \\text{VWAP}_t^{(W)} = \\frac{\\sum_{i=t-W+1}^{t} P_{\\text{typ}, i} V_i}{\\sum_{i=t-W+1}^{t} V_i + \\epsilon}, \\quad
       z_{\\text{VWAP}, t} = \\frac{C_t - \\text{VWAP}_t^{(W)}}{\\sigma_{\\text{VWAP}, t}^{(W)} + \\epsilon}
   .. math::
       \\text{CER}_t = \\frac{C_t - O_t}{(H_t - L_t) + \\epsilon}, \\quad
       \\text{KER}_t^{(W)} = \\frac{|C_t - C_{t-W}|}{\\sum_{i=t-W+1}^{t} |C_i - C_{i-1}| + \\epsilon}
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Tuple

import numpy as np
import pandas as pd

from .market_structure import compute_atr, normalize_ohlcv

_EPS = 1e-12


@dataclass(frozen=True)
class QuantFeatureConfig:
    """Configuration for stationary quantitative time-series features."""

    return_horizons: Tuple[int, ...] = (1, 3, 5, 10, 20, 60)
    vol_window: int = 20
    zscore_window: int = 48
    vwap_window: int = 48
    hurst_window: int = 96
    hurst_lags: Tuple[int, ...] = (2, 4, 8, 16)
    efficiency_window: int = 14
    atr_period: int = 14
    kf_q_pos: float = 1e-5
    kf_q_vel: float = 1e-6
    kf_r_obs: float = 1e-4
    kf_vel_decay: float = 0.98


def kalman_filter_1d(
    log_prices: np.ndarray,
    q_pos: float = 1e-5,
    q_vel: float = 1e-6,
    r_obs: float = 1e-4,
    vel_decay: float = 0.98,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Run a strictly causal 1D constant-velocity Kalman filter on log-prices.

    Returns:
        filtered_log_price: Posterior state estimate p_{t|t}
        velocity: Posterior slope estimate v_{t|t} (log-price units/bar)
        innovation_z: Standardized prediction residual nu_t / sqrt(S_t)
    """
    n = len(log_prices)
    filtered_p = np.full(n, np.nan, dtype=np.float64)
    velocity = np.full(n, np.nan, dtype=np.float64)
    innov_z = np.full(n, np.nan, dtype=np.float64)
    if n == 0:
        return filtered_p, velocity, innov_z

    first_valid = 0
    while first_valid < n and not np.isfinite(log_prices[first_valid]):
        first_valid += 1
    if first_valid >= n:
        return filtered_p, velocity, innov_z

    # State x = [p, v], F = [[1, 1], [0, phi]]
    phi = float(vel_decay)
    x0 = float(log_prices[first_valid])
    x1 = 0.0
    p00, p01, p11 = 1e-2, 0.0, 1e-4

    for t in range(first_valid, n):
        y = float(log_prices[t])
        if not np.isfinite(y):
            continue

        # Predict: x_{t|t-1} = F x_{t-1|t-1}, P_{t|t-1} = F P F^T + Q
        xp0 = x0 + x1
        xp1 = phi * x1

        fp00 = p00 + p01
        fp01 = phi * p01
        fp10 = p01 + p11
        fp11 = phi * p11

        pp00 = fp00 + fp10 + q_pos
        pp01 = fp01 + fp11
        pp11 = phi * fp11 + q_vel

        # Update
        nu = y - xp0
        s = pp00 + r_obs
        inv_s = 1.0 / max(s, _EPS)
        k0 = pp00 * inv_s
        k1 = pp01 * inv_s

        x0 = xp0 + k0 * nu
        x1 = xp1 + k1 * nu

        # Covariance update (Joseph-safe symmetric form for 2x2)
        p00 = max(_EPS, (1.0 - k0) * pp00)
        p01 = (1.0 - k0) * pp01
        p11 = max(_EPS, pp11 - k1 * pp01)

        filtered_p[t] = x0
        velocity[t] = x1
        innov_z[t] = nu / np.sqrt(max(s, _EPS))

    return filtered_p, velocity, innov_z


def compute_rolling_hurst(
    log_prices: pd.Series,
    window: int = 96,
    lags: Tuple[int, ...] = (2, 4, 8, 16),
) -> pd.Series:
    """Compute strictly causal rolling Hurst exponent via multi-lag diffusion scaling."""
    log_taus = np.log(np.asarray(lags, dtype=np.float64))
    x_centered = log_taus - log_taus.mean()
    denom = float(np.sum(x_centered ** 2))
    if denom <= _EPS:
        return pd.Series(np.full(len(log_prices), np.nan), index=log_prices.index)

    log_vars = []
    for idx, tau in enumerate(lags):
        eff_w = max(8, window - tau)
        sq_diff = (log_prices - log_prices.shift(tau)) ** 2
        v_tau = sq_diff.rolling(window=eff_w, min_periods=max(6, eff_w // 2)).mean()
        log_vars.append(np.log(v_tau.clip(lower=1e-16)))

    log_var_mat = np.column_stack([s.to_numpy(dtype=np.float64) for s in log_vars])
    # Slope of ln(Var) vs ln(tau) = sum(x_m * y_m) / sum(x_m^2); H = 0.5 * slope
    slope = np.sum(log_var_mat * x_centered[None, :], axis=1) / denom
    hurst = np.clip(0.5 * slope, 0.0, 1.0)
    return pd.Series(hurst, index=log_prices.index)


def compute_quant_features(
    df: pd.DataFrame,
    config: Optional[QuantFeatureConfig] = None,
) -> pd.DataFrame:
    """Compute all stationary, zero-lookahead quantitative mathematics features."""
    cfg = config or QuantFeatureConfig()
    clean_df = normalize_ohlcv(df)

    o = clean_df["open"]
    h = clean_df["high"]
    lo = clean_df["low"]
    c = clean_df["close"]
    v = clean_df["volume"].clip(lower=0.0)

    log_c = np.log(c.clip(lower=_EPS))
    log_o = np.log(o.clip(lower=_EPS))
    log_h = np.log(h.clip(lower=_EPS))
    log_lo = np.log(lo.clip(lower=_EPS))

    features: dict[str, pd.Series | np.ndarray] = {}

    # 1. Multi-horizon log returns: r(t, n) = ln(C_t / C_{t-n})
    for horizon in cfg.return_horizons:
        features[f"log_ret_{horizon}"] = log_c - log_c.shift(horizon)

    ret_1 = features["log_ret_1"] if "log_ret_1" in features else (log_c - log_c.shift(1))

    # 2. Realized Volatility & Garman-Klass OHLC Volatility
    w_vol = cfg.vol_window
    realized_vol = ret_1.rolling(window=w_vol, min_periods=w_vol).std(ddof=1)
    features["realized_vol"] = realized_vol

    gk_var_bar = 0.5 * ((log_h - log_lo) ** 2) - (2.0 * np.log(2.0) - 1.0) * ((log_c - log_o) ** 2)
    gk_var_roll = gk_var_bar.rolling(window=w_vol, min_periods=w_vol).mean().clip(lower=0.0)
    gk_vol = np.sqrt(gk_var_roll)
    features["garman_klass_vol"] = gk_vol
    features["gk_rv_ratio"] = gk_vol / (realized_vol + _EPS)

    atr_14 = compute_atr(clean_df, period=cfg.atr_period)
    features["atr_pct"] = atr_14 / (c + _EPS)

    # 3. Rolling Z-score normalization of price and volume
    w_z = cfg.zscore_window
    p_mean = c.rolling(window=w_z, min_periods=w_z).mean()
    p_std = c.rolling(window=w_z, min_periods=w_z).std(ddof=1)
    features["price_zscore"] = (c - p_mean) / (p_std + _EPS)

    log_v = np.log1p(v)
    v_mean = log_v.rolling(window=w_z, min_periods=w_z).mean()
    v_std = log_v.rolling(window=w_z, min_periods=w_z).std(ddof=1)
    features["volume_zscore"] = (log_v - v_mean) / (v_std + _EPS)

    # 4. 1D Kalman Filter on log-price
    kf_lp, kf_vel, kf_innov_z = kalman_filter_1d(
        log_c.to_numpy(dtype=np.float64),
        q_pos=cfg.kf_q_pos,
        q_vel=cfg.kf_q_vel,
        r_obs=cfg.kf_r_obs,
        vel_decay=cfg.kf_vel_decay,
    )
    kf_price = np.exp(kf_lp)
    features["kf_price"] = kf_price
    features["kf_velocity"] = kf_vel
    features["kf_velocity_vol_norm"] = kf_vel / (realized_vol.to_numpy() + _EPS)
    features["kf_innovation_z"] = kf_innov_z
    features["kf_spread_atr"] = (c.to_numpy() - kf_price) / (atr_14.to_numpy() + _EPS)

    # 5. Rolling Hurst Exponent & Regime Classification
    hurst = compute_rolling_hurst(log_c, window=cfg.hurst_window, lags=cfg.hurst_lags)
    features["hurst_exponent"] = hurst
    hurst_vals = hurst.to_numpy(dtype=np.float64)
    hurst_regime = np.where(
        np.isfinite(hurst_vals),
        np.where(hurst_vals > 0.55, 1, np.where(hurst_vals < 0.45, -1, 0)),
        0,
    ).astype(np.int8)
    features["hurst_regime"] = hurst_regime

    # 6. Volume-Weighted Momentum: VWAP Z-score deviation & Candle Body-to-Range Efficiency
    w_vw = cfg.vwap_window
    p_typ = (h + lo + c) / 3.0
    pv = p_typ * v
    pv2 = (p_typ ** 2) * v

    sum_v = v.rolling(window=w_vw, min_periods=w_vw).sum()
    sum_pv = pv.rolling(window=w_vw, min_periods=w_vw).sum()
    sum_pv2 = pv2.rolling(window=w_vw, min_periods=w_vw).sum()

    vwap = sum_pv / (sum_v + _EPS)
    vwap_var = (sum_pv2 / (sum_v + _EPS) - vwap ** 2).clip(lower=1e-12)
    vwap_std = np.sqrt(vwap_var)

    features["rolling_vwap"] = vwap
    features["vwap_zscore"] = (c - vwap) / (vwap_std + _EPS)

    bar_range = (h - lo) + _EPS
    cer_signed = (c - o) / bar_range
    cer_abs = (c - o).abs() / bar_range
    features["candle_body_efficiency"] = cer_signed
    features["candle_abs_efficiency"] = cer_abs

    vol_rel = v / (v.rolling(window=w_vol, min_periods=w_vol).mean() + _EPS)
    features["rel_volume"] = vol_rel
    features["vol_weighted_momentum"] = (cer_signed * vol_rel).ewm(
        span=cfg.efficiency_window, min_periods=cfg.efficiency_window, adjust=False
    ).mean()

    # Kaufman Efficiency Ratio (KER) over efficiency_window
    w_eff = cfg.efficiency_window
    net_move = (c - c.shift(w_eff)).abs()
    path_len = (c - c.shift(1)).abs().rolling(window=w_eff, min_periods=w_eff).sum()
    features["kaufman_efficiency_ratio"] = net_move / (path_len + _EPS)

    return pd.DataFrame(features, index=clean_df.index)
