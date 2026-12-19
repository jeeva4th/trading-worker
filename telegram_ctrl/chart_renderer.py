"""Matplotlib crisp candlestick PNG chart generator with S/R zones and Entry/SL/TP overlays."""

from __future__ import annotations

import asyncio
from io import BytesIO
from typing import Any

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle


def render_chart_png_sync(chart_payload: dict[str, Any]) -> bytes:
    """Render OHLC candlestick PNG image bytes with EMA20, Brain S/R levels, and Position lines."""
    symbol = str(chart_payload.get("symbol") or "XAU/USD")
    timeframe = str(chart_payload.get("timeframe") or "15m")
    regime = str(chart_payload.get("regime") or "SCAN")
    candles = list(chart_payload.get("candles") or [])
    pos = chart_payload.get("position")
    diag = chart_payload.get("diagnostics") or {}
    liq = diag.get("liquidity") or {}

    fig, ax = plt.subplots(figsize=(9.5, 4.8), dpi=150)
    fig.patch.set_facecolor("#0b0f17")
    ax.set_facecolor("#0e1420")

    if not candles:
        ax.text(
            0.5,
            0.5,
            f"No live candle feed available for {symbol} ({timeframe})",
            color="#94a3b8",
            ha="center",
            va="center",
            fontsize=12,
        )
        buf = BytesIO()
        fig.savefig(buf, format="png", bbox_inches="tight", facecolor=fig.get_facecolor())
        plt.close(fig)
        return buf.getvalue()

    closes = [float(c.get("close") or 0) for c in candles]
    highs = [float(c.get("high") or 0) for c in candles]
    lows = [float(c.get("low") or 0) for c in candles]
    opens = [float(c.get("open") or 0) for c in candles]

    # Plot candlesticks
    for idx, (o, h, l, c) in enumerate(zip(opens, highs, lows, closes)):
        bull = c >= o
        color = "#10b981" if bull else "#ef4444"
        ax.plot([idx, idx], [l, h], color=color, linewidth=1.0, zorder=2)
        body_lo = min(o, c)
        body_h = max(abs(c - o), (max(highs) - min(lows)) * 0.003)
        rect = Rectangle((idx - 0.32, body_lo), 0.64, body_h, facecolor=color, edgecolor=color, zorder=3)
        ax.add_patch(rect)

    # EMA 20 overlay
    if len(closes) >= 5:
        k = 2.0 / (min(20, len(closes)) + 1.0)
        ema_vals = [closes[0]]
        for px in closes[1:]:
            ema_vals.append(px * k + ema_vals[-1] * (1.0 - k))
        ax.plot(range(len(ema_vals)), ema_vals, color="#38bdf8", linewidth=1.35, label="EMA 20", zorder=4)

    # Brain Liquidity / S&R Zones
    ssl = liq.get("sellSideLiquidity")
    bsl = liq.get("buySideLiquidity")
    if ssl:
        ax.axhline(float(ssl), color="#f59e0b", linestyle=":", linewidth=1.0, alpha=0.8, label=f"Support/SSL {float(ssl):.2f}")
    if bsl:
        ax.axhline(float(bsl), color="#a855f7", linestyle=":", linewidth=1.0, alpha=0.8, label=f"Resist/BSL {float(bsl):.2f}")

    # Open Position / Proposed Entry, SL, TP overlays
    if pos:
        entry = pos.get("entryPrice")
        sl = pos.get("stopLoss")
        tp = pos.get("takeProfit")
        if entry:
            ax.axhline(float(entry), color="#e2e8f0", linestyle="--", linewidth=1.1, label=f"Entry {float(entry):.2f}")
        if sl:
            ax.axhline(float(sl), color="#ef4444", linestyle="--", linewidth=1.2, label=f"SL {float(sl):.2f}")
        if tp:
            ax.axhline(float(tp), color="#22c55e", linestyle="--", linewidth=1.2, label=f"TP {float(tp):.2f}")

    last_px = closes[-1]
    ax.set_title(
        f"AetherQuant | {symbol} ({timeframe})  Last: {last_px:,.2f}  | Regime: {regime}",
        color="#f8fafc",
        fontsize=11,
        fontweight="bold",
        loc="left",
        pad=10,
    )
    ax.grid(color="#1e293b", linestyle="-", linewidth=0.5, alpha=0.65)
    ax.tick_params(colors="#94a3b8", labelsize=8)
    for spine in ax.spines.values():
        spine.set_color("#1e293b")
    ax.yaxis.tick_right()
    ax.legend(
        loc="upper left",
        facecolor="#0f172a",
        edgecolor="#334155",
        labelcolor="#e2e8f0",
        fontsize=7.5,
        framealpha=0.88,
    )

    buf = BytesIO()
    fig.savefig(buf, format="png", bbox_inches="tight", facecolor=fig.get_facecolor())
    plt.close(fig)
    return buf.getvalue()


async def render_chart_png(chart_payload: dict[str, Any]) -> bytes:
    """Async non-blocking wrapper rendering chart PNG off the event loop."""
    return await asyncio.to_thread(render_chart_png_sync, chart_payload)


def render_equity_curve_png_sync(trades: list[dict[str, Any]], initial_balance: float = 100000.0) -> bytes:
    """Render cumulative equity curve PNG from trade history."""
    fig, ax = plt.subplots(figsize=(8.8, 4.0), dpi=150)
    fig.patch.set_facecolor("#0b0f17")
    ax.set_facecolor("#0e1420")

    ordered = list(reversed(trades)) if trades else []
    eq = float(initial_balance or 100000.0)
    series = [eq]
    for t in ordered:
        eq += float(t.get("pnl") or 0.0)
        series.append(eq)

    xs = list(range(len(series)))
    net = series[-1] - series[0]
    line_col = "#22c55e" if net >= 0 else "#ef4444"
    ax.plot(xs, series, color=line_col, linewidth=2.0)
    ax.fill_between(xs, series, min(series), color=line_col, alpha=0.14)
    ax.axhline(series[0], color="#64748b", linestyle=":", linewidth=1.0)
    ax.set_title(
        f"AetherQuant Equity Curve  ({len(ordered)} trades | Net: {net:+,.2f})",
        color="#f8fafc",
        fontsize=11,
        fontweight="bold",
        loc="left",
        pad=8,
    )
    ax.grid(color="#1e293b", linestyle="-", linewidth=0.5, alpha=0.65)
    ax.tick_params(colors="#94a3b8", labelsize=8)
    for spine in ax.spines.values():
        spine.set_color("#1e293b")
    ax.yaxis.tick_right()

    buf = BytesIO()
    fig.savefig(buf, format="png", bbox_inches="tight", facecolor=fig.get_facecolor())
    plt.close(fig)
    return buf.getvalue()


async def render_equity_curve_png(trades: list[dict[str, Any]], initial_balance: float = 100000.0) -> bytes:
    return await asyncio.to_thread(render_equity_curve_png_sync, trades, initial_balance)
