"""Algorithmic Market Structure Engine (Zero Lookahead, OHLCV-Only).

Mathematical Specification
--------------------------
All quantities at bar index :math:`t` depend strictly on OHLCV data
:math:`\\{(O_s, H_s, L_s, C_s, V_s)\\}_{s=0}^{t}` (zero future leakage):

1. **Causal Average True Range (Wilder ATR-14):**
   .. math::
       \\text{TR}_t = \\max\\bigl(H_t - L_t,\\; |H_t - C_{t-1}|,\\; |L_t - C_{t-1}|\\bigr), \\quad
       \\text{ATR}_{n, t} = \\frac{1}{n}\\text{TR}_t + \\left(1 - \\frac{1}{n}\\right)\\text{ATR}_{n, t-1}

2. **Causal Fractal Swing Pivots (Window :math:`k` left, :math:`k` right):**
   A pivot candidate at bar :math:`p = t - k` is ONLY confirmed at bar :math:`t`:
   .. math::
       \\text{SwingHigh}_t \\iff \\left(H_{t-k} > \\max_{j \\in [t-2k,\\, t-k-1]} H_j\\right)
       \\land \\left(H_{t-k} \\ge \\max_{j \\in [t-k+1,\\, t]} H_j\\right)
   .. math::
       \\text{SwingLow}_t \\iff \\left(L_{t-k} < \\min_{j \\in [t-2k,\\, t-k-1]} L_j\\right)
       \\land \\left(L_{t-k} \\le \\min_{j \\in [t-k+1,\\, t]} L_j\\right)

3. **Trend State Machine & Structural Breaks:**
   - Higher High / Lower High: :math:`\\text{HH} \\iff S_H^{\\text{new}} > S_H^{\\text{prev}}`, :math:`\\text{LH}` otherwise.
   - Higher Low / Lower Low: :math:`\\text{HL} \\iff S_L^{\\text{new}} > S_L^{\\text{prev}}`, :math:`\\text{LL}` otherwise.
   - **BOS (Break of Structure):** First candle close beyond the active confirmed swing extreme in the prevailing trend direction:
     :math:`C_t > S_H` (bullish) or :math:`C_t < S_L` (bearish).
   - **Valid CHoCH (Change of Character):** Candle close breaking the protected opposing swing (:math:`C_t < S_L^{\\text{prot}}` in bullish regime, :math:`C_t > S_H^{\\text{prot}}` in bearish regime) **only** when the prior extreme was causally swept first; otherwise flagged as an invalid (internal) break.
   - **CHoCH+ (Failed Extreme):** A confirmed failed HH (:math:`\\text{LH}`) in a bullish regime followed by :math:`C_t < S_L`, or a confirmed failed LL (:math:`\\text{HL}`) in a bearish regime followed by :math:`C_t > S_H`.

4. **ATR-Normalized Structural Distance & Fair Value Gaps (FVG):**
   .. math::
       d_{t}^{\\text{SH}} = \\frac{C_t - S_{H, t}}{\\text{ATR}_{14, t}}, \\quad
       d_{t}^{\\text{SL}} = \\frac{C_t - S_{L, t}}{\\text{ATR}_{14, t}}, \\quad
       d_{t}^{\\text{FVG}} = \\frac{C_t - M_{\\text{FVG}, t}}{\\text{ATR}_{14, t}}
   where a bullish FVG forms causally at :math:`t` if :math:`L_t > H_{t-2}` with midpoint :math:`M_{\\text{FVG}} = \\frac{1}{2}(L_t + H_{t-2})`, and a bearish FVG forms if :math:`H_t < L_{t-2}` with midpoint :math:`M_{\\text{FVG}} = \\frac{1}{2}(H_t + L_{t-2})`.

5. **Zero-Lookahead Multi-Timeframe (MTF) Alignment:**
   Higher-timeframe (HTF) bars are constructed exclusively from strictly completed HTF buckets prior to the current LTF bar's bucket, guaranteeing invariance under DataFrame truncation at any bar :math:`t`.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

import numpy as np
import pandas as pd

_EPS = 1e-12

_TIMEFRAME_MINUTES = {
    "1m": 1,
    "3m": 3,
    "5m": 5,
    "15m": 15,
    "30m": 30,
    "1h": 60,
    "2h": 120,
    "4h": 240,
    "6h": 360,
    "12h": 720,
    "1d": 1440,
    "1w": 10080,
}


def recommended_pivot_window(timeframe: str) -> int:
    """Return recommended causal fractal window ``k`` matched to chart timeframe."""
    tf = timeframe.strip().lower()
    mins = _TIMEFRAME_MINUTES.get(tf, 15)
    if mins <= 5:
        return 7
    if mins <= 30:
        return 5
    if mins <= 120:
        return 4
    return 3


@dataclass(frozen=True)
class MarketStructureConfig:
    """Configuration for the zero-lookahead Market Structure Engine."""

    ltf_timeframe: str = "15m"
    htf_timeframe: str = "4h"
    pivot_k: Optional[int] = None
    htf_pivot_k: Optional[int] = None
    atr_period: int = 14
    max_active_fvgs: int = 40
    htf_bar_ratio: Optional[int] = None

    def resolved_ltf_k(self) -> int:
        return self.pivot_k if self.pivot_k is not None else recommended_pivot_window(self.ltf_timeframe)

    def resolved_htf_k(self) -> int:
        return self.htf_pivot_k if self.htf_pivot_k is not None else recommended_pivot_window(self.htf_timeframe)

    def resolved_htf_ratio(self) -> int:
        if self.htf_bar_ratio is not None:
            return max(2, int(self.htf_bar_ratio))
        ltf_m = _TIMEFRAME_MINUTES.get(self.ltf_timeframe.strip().lower(), 15)
        htf_m = _TIMEFRAME_MINUTES.get(self.htf_timeframe.strip().lower(), 240)
        return max(2, int(round(htf_m / max(1, ltf_m))))


def normalize_ohlcv(df: pd.DataFrame) -> pd.DataFrame:
    """Return a clean copy with canonical lowercase OHLCV columns without mutating input."""
    out = df.copy()
    rename_map = {}
    for col in out.columns:
        low = str(col).strip().lower()
        if low in {"open", "high", "low", "close", "volume", "timestamp", "time", "date", "datetime"}:
            rename_map[col] = "timestamp" if low in {"time", "date", "datetime"} else low
    if rename_map:
        out = out.rename(columns=rename_map)

    required = ["open", "high", "low", "close", "volume"]
    missing = [c for c in required if c not in out.columns]
    if missing:
        raise ValueError(f"OHLCV DataFrame missing required columns: {missing}")

    for col in required:
        out[col] = pd.to_numeric(out[col], errors="coerce").astype(float)
    return out


def compute_atr(df: pd.DataFrame, period: int = 14) -> pd.Series:
    """Compute strictly causal Wilder ATR(period)."""
    high = df["high"]
    low = df["low"]
    prev_close = df["close"].shift(1)

    tr1 = high - low
    tr2 = (high - prev_close).abs()
    tr3 = (low - prev_close).abs()
    tr = pd.concat([tr1, tr2, tr3], axis=1).max(axis=1)
    tr.iloc[0] = (high.iloc[0] - low.iloc[0]) if len(tr) > 0 else np.nan
    atr = tr.ewm(alpha=1.0 / period, min_periods=period, adjust=False).mean()
    return atr


def _extract_timestamps_ns(df: pd.DataFrame) -> Optional[np.ndarray]:
    """Extract int64 nanosecond timestamps if index or timestamp column is datetime/numeric."""
    if isinstance(df.index, pd.DatetimeIndex):
        return df.index.asi8
    if "timestamp" in df.columns:
        ts = df["timestamp"]
        if pd.api.types.is_datetime64_any_dtype(ts):
            return pd.DatetimeIndex(ts).asi8
        vals = pd.to_numeric(ts, errors="coerce").to_numpy(dtype=np.float64)
        if np.isfinite(vals).all() and len(vals) > 0:
            med = float(np.median(vals))
            if med > 1e17:  # already ns
                return vals.astype(np.int64)
            if med > 1e14:  # microseconds
                return (vals * 1_000).astype(np.int64)
            if med > 1e11:  # milliseconds
                return (vals * 1_000_000).astype(np.int64)
            return (vals * 1_000_000_000).astype(np.int64)
    return None


def _compute_single_tf_structure(
    df: pd.DataFrame,
    k: int,
    atr_period: int,
    max_active_fvgs: int,
) -> pd.DataFrame:
    """Compute zero-lookahead market structure features on a single timeframe."""
    n = len(df)
    high = df["high"]
    low = df["low"]
    open_ = df["open"]
    close = df["close"]

    atr = compute_atr(df, period=atr_period)

    # 1. Causal fractal swing pivots: confirmed ONLY at bar t = p + k.
    #    At bar t, center = t - k, left = [t-2k, t-k-1], right = [t-k+1, t].
    center_high = high.shift(k)
    left_high_max = high.shift(k + 1).rolling(window=k, min_periods=k).max()
    right_high_max = high.rolling(window=k, min_periods=k).max()
    is_sh_conf = (center_high > left_high_max) & (center_high >= right_high_max)

    center_low = low.shift(k)
    left_low_min = low.shift(k + 1).rolling(window=k, min_periods=k).min()
    right_low_min = low.rolling(window=k, min_periods=k).min()
    is_sl_conf = (center_low < left_low_min) & (center_low <= right_low_min)

    sh_conf_price = np.where(is_sh_conf.fillna(False), center_high.to_numpy(), np.nan)
    sl_conf_price = np.where(is_sl_conf.fillna(False), center_low.to_numpy(), np.nan)

    # 2. Vectorized causal 3-bar Fair Value Gap (FVG) detection at bar t.
    #    Bullish FVG: L_t > H_{t-2}, zone [H_{t-2}, L_t]
    #    Bearish FVG: H_t < L_{t-2}, zone [H_t, L_{t-2}]
    h_t2 = high.shift(2).to_numpy()
    l_t2 = low.shift(2).to_numpy()
    h_arr = high.to_numpy()
    l_arr = low.to_numpy()
    c_arr = close.to_numpy()
    atr_arr = atr.to_numpy()

    bull_fvg_new = (l_arr > h_t2) & np.isfinite(h_t2)
    bear_fvg_new = (h_arr < l_t2) & np.isfinite(l_t2)

    # 3. Sequential O(N) causal state machine for Trend State, BOS, Valid/Invalid CHoCH, CHoCH+, FVG tracking.
    trend_state = np.zeros(n, dtype=np.int8)
    hh_flag = np.zeros(n, dtype=np.int8)
    hl_flag = np.zeros(n, dtype=np.int8)
    lh_flag = np.zeros(n, dtype=np.int8)
    ll_flag = np.zeros(n, dtype=np.int8)

    bos_bull = np.zeros(n, dtype=np.int8)
    bos_bear = np.zeros(n, dtype=np.int8)
    valid_choch_bull = np.zeros(n, dtype=np.int8)
    valid_choch_bear = np.zeros(n, dtype=np.int8)
    invalid_choch_bull = np.zeros(n, dtype=np.int8)
    invalid_choch_bear = np.zeros(n, dtype=np.int8)
    choch_plus_bull = np.zeros(n, dtype=np.int8)
    choch_plus_bear = np.zeros(n, dtype=np.int8)

    last_sh_arr = np.full(n, np.nan, dtype=np.float64)
    last_sl_arr = np.full(n, np.nan, dtype=np.float64)
    prot_sh_arr = np.full(n, np.nan, dtype=np.float64)
    prot_sl_arr = np.full(n, np.nan, dtype=np.float64)

    dist_sh_atr = np.full(n, np.nan, dtype=np.float64)
    dist_sl_atr = np.full(n, np.nan, dtype=np.float64)
    dist_bull_fvg_atr = np.full(n, np.nan, dtype=np.float64)
    dist_bear_fvg_atr = np.full(n, np.nan, dtype=np.float64)
    dist_nearest_fvg_atr = np.full(n, np.nan, dtype=np.float64)
    active_fvg_count = np.zeros(n, dtype=np.int32)

    bars_since_bos = np.full(n, np.nan, dtype=np.float64)
    bars_since_choch = np.full(n, np.nan, dtype=np.float64)
    bars_since_choch_plus = np.full(n, np.nan, dtype=np.float64)

    # State variables
    cur_trend = 0
    last_sh = np.nan
    prev_sh = np.nan
    last_sl = np.nan
    prev_sl = np.nan
    last_high_cls = 0  # +1 HH, -1 LH
    last_low_cls = 0   # +1 HL, -1 LL

    prot_sl = np.nan
    prot_sh = np.nan
    prior_high_swept = False
    prior_low_swept = False

    sh_broken = False
    sl_broken = False
    prot_sl_broken = False
    prot_sh_broken = False

    failed_hh_pending = False
    failed_ll_pending = False

    last_bos_idx = -1
    last_choch_idx = -1
    last_choch_plus_idx = -1

    # Active FVGs: list of tuples (bottom, top, mid)
    active_bull_fvgs: list[tuple[float, float, float]] = []
    active_bear_fvgs: list[tuple[float, float, float]] = []

    for t in range(n):
        c = c_arr[t]
        h = h_arr[t]
        lo = l_arr[t]

        # Track whether price swept prior confirmed extremes (for Valid vs Invalid CHoCH)
        if np.isfinite(last_sh) and h > last_sh:
            prior_high_swept = True
        if np.isfinite(last_sl) and lo < last_sl:
            prior_low_swept = True

        # A. Process newly confirmed Swing High at t (originated at t - k)
        if np.isfinite(sh_conf_price[t]):
            new_sh = float(sh_conf_price[t])
            prev_sh = last_sh
            last_sh = new_sh
            sh_broken = False

            if np.isfinite(prev_sh):
                if new_sh > prev_sh:
                    last_high_cls = 1
                    hh_flag[t] = 1
                    failed_hh_pending = False
                    prior_high_swept = True
                    # Protected SL is the most recent confirmed SL that launched this HH
                    if np.isfinite(last_sl):
                        prot_sl = last_sl
                        prot_sl_broken = False
                else:
                    last_high_cls = -1
                    lh_flag[t] = 1
                    if cur_trend == 1:
                        failed_hh_pending = True

            # Update protected SH in bearish structure
            if cur_trend <= 0:
                prot_sh = new_sh
                prot_sh_broken = False

        # B. Process newly confirmed Swing Low at t (originated at t - k)
        if np.isfinite(sl_conf_price[t]):
            new_sl = float(sl_conf_price[t])
            prev_sl = last_sl
            last_sl = new_sl
            sl_broken = False

            if np.isfinite(prev_sl):
                if new_sl > prev_sl:
                    last_low_cls = 1
                    hl_flag[t] = 1
                    if cur_trend == -1:
                        failed_ll_pending = True
                else:
                    last_low_cls = -1
                    ll_flag[t] = 1
                    failed_ll_pending = False
                    prior_low_swept = True
                    if np.isfinite(last_sh):
                        prot_sh = last_sh
                        prot_sh_broken = False

            if cur_trend >= 0:
                prot_sl = new_sl
                prot_sl_broken = False

        # Initial trend assignment from HH/HL vs LH/LL when trend is neutral
        if cur_trend == 0:
            if last_high_cls == 1 and last_low_cls == 1:
                cur_trend = 1
            elif last_high_cls == -1 and last_low_cls == -1:
                cur_trend = -1

        # C. Structural Break Signals on candle close C_t
        # 1) Bullish BOS: close beyond last confirmed SH in bullish/neutral regime
        if np.isfinite(last_sh) and not sh_broken and c > last_sh:
            if cur_trend == 1:
                bos_bull[t] = 1
                sh_broken = True
                last_bos_idx = t
                failed_hh_pending = False
                if np.isfinite(last_sl):
                    prot_sl = last_sl
                    prot_sl_broken = False
            elif cur_trend == 0:
                bos_bull[t] = 1
                sh_broken = True
                cur_trend = 1
                last_bos_idx = t
                if np.isfinite(last_sl):
                    prot_sl = last_sl
                    prot_sl_broken = False

        # 2) Bearish BOS: close below last confirmed SL in bearish/neutral regime
        if np.isfinite(last_sl) and not sl_broken and c < last_sl:
            if cur_trend == -1:
                bos_bear[t] = 1
                sl_broken = True
                last_bos_idx = t
                failed_ll_pending = False
                if np.isfinite(last_sh):
                    prot_sh = last_sh
                    prot_sh_broken = False
            elif cur_trend == 0:
                bos_bear[t] = 1
                sl_broken = True
                cur_trend = -1
                last_bos_idx = t
                if np.isfinite(last_sh):
                    prot_sh = last_sh
                    prot_sh_broken = False

        # 3) CHoCH+ (Failed Extreme followed by opposing break)
        if failed_hh_pending and np.isfinite(last_sl) and c < last_sl:
            choch_plus_bear[t] = 1
            last_choch_plus_idx = t
            failed_hh_pending = False
        if failed_ll_pending and np.isfinite(last_sh) and c > last_sh:
            choch_plus_bull[t] = 1
            last_choch_plus_idx = t
            failed_ll_pending = False

        # 4) Valid vs Invalid CHoCH (breaking protected opposing swing)
        if cur_trend == 1 and np.isfinite(prot_sl) and not prot_sl_broken and c < prot_sl:
            prot_sl_broken = True
            if prior_high_swept:
                valid_choch_bear[t] = 1
                cur_trend = -1
                last_choch_idx = t
                prior_high_swept = False
                if np.isfinite(last_sh):
                    prot_sh = last_sh
                    prot_sh_broken = False
            else:
                invalid_choch_bear[t] = 1

        elif cur_trend == -1 and np.isfinite(prot_sh) and not prot_sh_broken and c > prot_sh:
            prot_sh_broken = True
            if prior_low_swept:
                valid_choch_bull[t] = 1
                cur_trend = 1
                last_choch_idx = t
                prior_low_swept = False
                if np.isfinite(last_sl):
                    prot_sl = last_sl
                    prot_sl_broken = False
            else:
                invalid_choch_bull[t] = 1

        # D. Update Active Fair Value Gaps (mitigate prior FVGs first, then append new at t)
        if active_bull_fvgs:
            active_bull_fvgs = [(b, top, mid) for (b, top, mid) in active_bull_fvgs if lo > b]
        if active_bear_fvgs:
            active_bear_fvgs = [(b, top, mid) for (b, top, mid) in active_bear_fvgs if h < top]

        if bull_fvg_new[t]:
            b = float(h_t2[t])
            top = float(lo)
            active_bull_fvgs.append((b, top, 0.5 * (b + top)))
            if len(active_bull_fvgs) > max_active_fvgs:
                active_bull_fvgs = active_bull_fvgs[-max_active_fvgs:]

        if bear_fvg_new[t]:
            b = float(h)
            top = float(l_t2[t])
            active_bear_fvgs.append((b, top, 0.5 * (b + top)))
            if len(active_bear_fvgs) > max_active_fvgs:
                active_bear_fvgs = active_bear_fvgs[-max_active_fvgs:]

        # E. Record outputs at bar t
        trend_state[t] = cur_trend
        last_sh_arr[t] = last_sh
        last_sl_arr[t] = last_sl
        prot_sh_arr[t] = prot_sh
        prot_sl_arr[t] = prot_sl

        a = atr_arr[t]
        if np.isfinite(a) and a > _EPS:
            if np.isfinite(last_sh):
                dist_sh_atr[t] = (c - last_sh) / a
            if np.isfinite(last_sl):
                dist_sl_atr[t] = (c - last_sl) / a

            best_bull = np.nan
            if active_bull_fvgs:
                mids_b = np.array([m for _, _, m in active_bull_fvgs], dtype=np.float64)
                idx_b = int(np.argmin(np.abs(c - mids_b)))
                best_bull = (c - mids_b[idx_b]) / a
                dist_bull_fvg_atr[t] = best_bull

            best_bear = np.nan
            if active_bear_fvgs:
                mids_r = np.array([m for _, _, m in active_bear_fvgs], dtype=np.float64)
                idx_r = int(np.argmin(np.abs(c - mids_r)))
                best_bear = (c - mids_r[idx_r]) / a
                dist_bear_fvg_atr[t] = best_bear

            if np.isfinite(best_bull) and np.isfinite(best_bear):
                dist_nearest_fvg_atr[t] = best_bull if abs(best_bull) <= abs(best_bear) else best_bear
            elif np.isfinite(best_bull):
                dist_nearest_fvg_atr[t] = best_bull
            elif np.isfinite(best_bear):
                dist_nearest_fvg_atr[t] = best_bear

        active_fvg_count[t] = len(active_bull_fvgs) + len(active_bear_fvgs)
        if last_bos_idx >= 0:
            bars_since_bos[t] = float(t - last_bos_idx)
        if last_choch_idx >= 0:
            bars_since_choch[t] = float(t - last_choch_idx)
        if last_choch_plus_idx >= 0:
            bars_since_choch_plus[t] = float(t - last_choch_plus_idx)

    return pd.DataFrame(
        {
            "atr_14": atr_arr,
            "swing_high_confirmed": sh_conf_price,
            "swing_low_confirmed": sl_conf_price,
            "last_swing_high": last_sh_arr,
            "last_swing_low": last_sl_arr,
            "protected_swing_high": prot_sh_arr,
            "protected_swing_low": prot_sl_arr,
            "hh_event": hh_flag,
            "hl_event": hl_flag,
            "lh_event": lh_flag,
            "ll_event": ll_flag,
            "trend_state": trend_state,
            "bos_bull": bos_bull,
            "bos_bear": bos_bear,
            "bos_signal": (bos_bull.astype(np.int8) - bos_bear.astype(np.int8)),
            "valid_choch_bull": valid_choch_bull,
            "valid_choch_bear": valid_choch_bear,
            "valid_choch_signal": (valid_choch_bull.astype(np.int8) - valid_choch_bear.astype(np.int8)),
            "invalid_choch_bull": invalid_choch_bull,
            "invalid_choch_bear": invalid_choch_bear,
            "choch_plus_bull": choch_plus_bull,
            "choch_plus_bear": choch_plus_bear,
            "choch_plus_signal": (choch_plus_bull.astype(np.int8) - choch_plus_bear.astype(np.int8)),
            "dist_swing_high_atr": dist_sh_atr,
            "dist_swing_low_atr": dist_sl_atr,
            "dist_bull_fvg_atr": dist_bull_fvg_atr,
            "dist_bear_fvg_atr": dist_bear_fvg_atr,
            "dist_nearest_fvg_atr": dist_nearest_fvg_atr,
            "active_fvg_count": active_fvg_count,
            "bars_since_bos": bars_since_bos,
            "bars_since_choch": bars_since_choch,
            "bars_since_choch_plus": bars_since_choch_plus,
        },
        index=df.index,
    )


def _compute_causal_htf_trend(df: pd.DataFrame, cfg: MarketStructureConfig) -> pd.Series:
    """Compute strictly completed Higher-Timeframe trend_state mapped causally to LTF bars.

    Every LTF bar t in bucket b_t sees ONLY HTF buckets strictly < b_t, guaranteeing
    bit-for-bit truncation invariance at any bar t.
    """
    n = len(df)
    if n == 0:
        return pd.Series(dtype=np.int8, index=df.index)

    ts_ns = _extract_timestamps_ns(df)
    ratio = cfg.resolved_htf_ratio()
    htf_mins = _TIMEFRAME_MINUTES.get(cfg.htf_timeframe.strip().lower(), 240)
    htf_ns = int(htf_mins) * 60 * 1_000_000_000

    if ts_ns is not None and len(ts_ns) == n:
        bucket_ids = ts_ns // htf_ns
    else:
        bucket_ids = np.arange(n, dtype=np.int64) // ratio

    # Aggregate only complete buckets (< current bucket_id at each LTF row)
    # Because bucket_ids are monotonic non-decreasing, all bars with bucket_id < cur_bucket
    # have already occurred prior to row t.
    tmp = pd.DataFrame(
        {
            "bucket": bucket_ids,
            "open": df["open"].to_numpy(),
            "high": df["high"].to_numpy(),
            "low": df["low"].to_numpy(),
            "close": df["close"].to_numpy(),
            "volume": df["volume"].to_numpy(),
        }
    )
    htf_bars = (
        tmp.groupby("bucket", sort=True)
        .agg(
            open=("open", "first"),
            high=("high", "max"),
            low=("low", "min"),
            close=("close", "last"),
            volume=("volume", "sum"),
        )
        .reset_index()
    )

    if len(htf_bars) < 2:
        return pd.Series(np.zeros(n, dtype=np.int8), index=df.index)

    htf_struct = _compute_single_tf_structure(
        htf_bars[["open", "high", "low", "close", "volume"]],
        k=cfg.resolved_htf_k(),
        atr_period=cfg.atr_period,
        max_active_fvgs=cfg.max_active_fvgs,
    )
    htf_buckets = htf_bars["bucket"].to_numpy()
    htf_trends = htf_struct["trend_state"].to_numpy(dtype=np.int8)

    # Map each LTF row's bucket_id b_t -> last HTF bucket strictly < b_t
    # searchsorted(..., side='left') - 1 gives the largest index j where htf_buckets[j] < b_t.
    pos = np.searchsorted(htf_buckets, bucket_ids, side="left") - 1
    mapped_htf_trend = np.where(pos >= 0, htf_trends[np.maximum(pos, 0)], 0).astype(np.int8)
    return pd.Series(mapped_htf_trend, index=df.index)


def compute_market_structure(
    df: pd.DataFrame,
    config: Optional[MarketStructureConfig] = None,
) -> pd.DataFrame:
    """Compute all non-repainting Market Structure + MTF Alignment features from OHLCV data."""
    cfg = config or MarketStructureConfig()
    clean_df = normalize_ohlcv(df)
    ltf_struct = _compute_single_tf_structure(
        clean_df,
        k=cfg.resolved_ltf_k(),
        atr_period=cfg.atr_period,
        max_active_fvgs=cfg.max_active_fvgs,
    )

    htf_trend = _compute_causal_htf_trend(clean_df, cfg)
    ltf_trend = ltf_struct["trend_state"]

    mtf_alignment = np.where(
        (ltf_trend != 0) & (htf_trend != 0),
        np.where(ltf_trend == htf_trend, 1, -1),
        0,
    ).astype(np.int8)

    ltf_struct["htf_trend_state"] = htf_trend
    ltf_struct["mtf_alignment"] = mtf_alignment
    return ltf_struct
