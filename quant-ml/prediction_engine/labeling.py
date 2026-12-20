"""Target Labeling Engine: Triple-Barrier Method & Volatility-Normalized Forward Return.

Mathematical Specification
--------------------------
Labels are supervised training targets defined strictly over forward windows
:math:`s \\in [t+1, t+T]` while **volatility scaling** :math:`\\sigma_t` uses
strictly causal past information up to bar :math:`t`:

1. **Triple-Barrier Labeling (Lopez de Prado):**
   At bar :math:`t`, let :math:`P_t = C_t` and :math:`\\text{ATR}_{14, t}` be causal:
   .. math::
       B_{\\text{up}, t} = P_t + u \\cdot \\text{ATR}_{14, t}, \\qquad
       B_{\\text{dn}, t} = P_t - d \\cdot \\text{ATR}_{14, t}, \\qquad
       t_{\\text{vert}} = t + T
   Let :math:`\\tau_{\\text{up}} = \\inf\\{s > t : H_s \\ge B_{\\text{up}, t}\\}` and
   :math:`\\tau_{\\text{dn}} = \\inf\\{s > t : L_s \\le B_{\\text{dn}, t}\\}`:
   .. math::
       y_t = \\begin{cases}
         +1 & \\text{if } \\tau_{\\text{up}} \\le t_{\\text{vert}} \\text{ and } \\tau_{\\text{up}} < \\tau_{\\text{dn}}, \\\\
         -1 & \\text{if } \\tau_{\\text{dn}} \\le t_{\\text{vert}} \\text{ and } \\tau_{\\text{dn}} < \\tau_{\\text{up}}, \\\\
          0 & \\text{if vertical barrier } t_{\\text{vert}} \\text{ reached first (or intra-bar tie).}
       \\end{cases}
   We also record the event completion index :math:`t_{\\text{end}}(t) = \\min(\\tau_{\\text{up}}, \\tau_{\\text{dn}}, t_{\\text{vert}})`
   so Purged & Embargoed Walk-Forward CV can purge any training label interval
   :math:`[i, t_{\\text{end}}(i)]` that overlaps a validation/test fold.

2. **Volatility-Normalized Forward Return:**
   .. math::
       y_t^{\\text{vol}} = \\frac{\\ln(C_{t+h} / C_t)}{\\sigma_t + \\epsilon}
   where :math:`\\sigma_t = \\text{ATR}_{14, t} / C_t` (or rolling realized volatility).
   Observations with :math:`t + T \\ge N` (or :math:`t + h \\ge N`) receive ``NaN``
   to avoid right-censoring bias.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Optional

import numpy as np
import pandas as pd

from .market_structure import compute_atr, normalize_ohlcv

_EPS = 1e-12


@dataclass(frozen=True)
class TripleBarrierConfig:
    """Configuration for Triple-Barrier and Volatility-Normalized labeling."""

    upper_atr_mult: float = 2.0  # u (profit target multiple -> b = u / d)
    lower_atr_mult: float = 1.0  # d (stop-loss multiple)
    max_holding_bars: int = 24   # T (vertical time barrier)
    atr_period: int = 14
    tie_breaker: Literal["neutral", "open_proximity"] = "neutral"
    vol_norm_horizon: int = 12   # h for volatility-scaled forward return


def compute_triple_barrier_labels(
    df: pd.DataFrame,
    config: Optional[TripleBarrierConfig] = None,
    atr_series: Optional[pd.Series] = None,
) -> pd.DataFrame:
    """Compute Triple-Barrier labels (+1, -1, 0) and exact label completion indices t_end."""
    cfg = config or TripleBarrierConfig()
    clean_df = normalize_ohlcv(df)
    n = len(clean_df)

    atr = atr_series.to_numpy(dtype=np.float64) if atr_series is not None else compute_atr(clean_df, cfg.atr_period).to_numpy(dtype=np.float64)
    o = clean_df["open"].to_numpy(dtype=np.float64)
    h = clean_df["high"].to_numpy(dtype=np.float64)
    lo = clean_df["low"].to_numpy(dtype=np.float64)
    c = clean_df["close"].to_numpy(dtype=np.float64)

    labels = np.full(n, np.nan, dtype=np.float64)
    t_hit = np.full(n, -1, dtype=np.int64)
    holding_bars = np.full(n, np.nan, dtype=np.float64)
    upper_barrier = np.full(n, np.nan, dtype=np.float64)
    lower_barrier = np.full(n, np.nan, dtype=np.float64)
    realized_ret = np.full(n, np.nan, dtype=np.float64)

    horizon = int(cfg.max_holding_bars)
    u = float(cfg.upper_atr_mult)
    d = float(cfg.lower_atr_mult)

    last_valid_t = n - horizon - 1
    for t in range(max(0, last_valid_t + 1)):
        a = atr[t]
        p0 = c[t]
        if not np.isfinite(a) or a <= _EPS or not np.isfinite(p0) or p0 <= _EPS:
            continue

        b_up = p0 + u * a
        b_dn = max(_EPS, p0 - d * a)
        upper_barrier[t] = b_up
        lower_barrier[t] = b_dn

        end_t = t + horizon
        lbl = 0.0
        hit_idx = end_t
        exit_px = c[end_t]

        for s in range(t + 1, end_t + 1):
            hit_up = h[s] >= b_up
            hit_dn = lo[s] <= b_dn
            if hit_up and hit_dn:
                hit_idx = s
                if cfg.tie_breaker == "open_proximity":
                    if abs(o[s] - b_up) <= abs(o[s] - b_dn):
                        lbl = 1.0
                        exit_px = b_up
                    else:
                        lbl = -1.0
                        exit_px = b_dn
                else:
                    lbl = 0.0
                    exit_px = c[s]
                break
            elif hit_up:
                lbl = 1.0
                hit_idx = s
                exit_px = b_up
                break
            elif hit_dn:
                lbl = -1.0
                hit_idx = s
                exit_px = b_dn
                break

        labels[t] = lbl
        t_hit[t] = hit_idx
        holding_bars[t] = float(hit_idx - t)
        realized_ret[t] = float(np.log(max(exit_px, _EPS) / p0))

    return pd.DataFrame(
        {
            "tb_label": labels,
            "tb_t_hit": t_hit,
            "tb_holding_bars": holding_bars,
            "tb_upper_barrier": upper_barrier,
            "tb_lower_barrier": lower_barrier,
            "tb_realized_log_ret": realized_ret,
        },
        index=clean_df.index,
    )


def compute_volatility_scaled_return(
    df: pd.DataFrame,
    horizon: int = 12,
    atr_period: int = 14,
    atr_series: Optional[pd.Series] = None,
) -> pd.Series:
    """Compute volatility-normalized forward log return: y_t = ln(C_{t+h}/C_t) / (ATR_{14,t} / C_t)."""
    clean_df = normalize_ohlcv(df)
    c = clean_df["close"]
    atr = atr_series if atr_series is not None else compute_atr(clean_df, period=atr_period)
    sigma_t = atr / (c + _EPS)
    fwd_log_ret = np.log(c.shift(-horizon).clip(lower=_EPS) / c.clip(lower=_EPS))
    return fwd_log_ret / (sigma_t + _EPS)
