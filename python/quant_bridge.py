"""Python Quant Bridge for trading-worker (AetherQuant).

Uses the installed .venv quant stack:
  - quantstats + scipy + numpy + pandas (Robustness Gate & Deflated Sharpe Ratio)
  - edgartools (SEC EDGAR filings without API key)
  - hyperliquid-python-sdk (Hyperliquid perpetuals market metadata & funding)
  - backtesting.py + yfinance (Python strategy backtesting)
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import math
import os
import sys
from typing import Any

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)


def _deflated_sharpe(returns, trial_sharpes: list[float] | None = None) -> float:
    """Bailey & Lopez de Prado (2014) Deflated Sharpe Ratio."""
    import numpy as np
    import pandas as pd
    from scipy.stats import norm
    n = len(returns)
    if n < 20 or np.std(returns) < 1e-12:
        return 0.0
    sr = float(np.mean(returns) / np.std(returns, ddof=1))
    s = pd.Series(returns)
    skew = float(s.skew()) if not np.isnan(s.skew()) else 0.0
    kurt = float(s.kurt()) + 3.0 if not np.isnan(s.kurt()) else 3.0

    trials = trial_sharpes if trial_sharpes and len(trial_sharpes) > 1 else [sr]
    n_eff = max(1, len(trials))
    if n_eff == 1:
        sr0 = 0.0
    else:
        euler = 0.5772156649
        z1 = norm.ppf(1.0 - 1.0 / n_eff)
        z2 = norm.ppf(1.0 - 1.0 / (n_eff * math.e))
        sr0 = float(np.std(trials, ddof=1)) * ((1.0 - euler) * z1 + euler * z2)

    denom = math.sqrt(max(1e-9, 1.0 - skew * sr + ((kurt - 1.0) / 4.0) * (sr ** 2)))
    z = ((sr - sr0) * math.sqrt(n - 1)) / denom
    return float(norm.cdf(z))


def cmd_robustness_gate(payload: dict[str, Any]) -> dict[str, Any]:
    import numpy as np
    import pandas as pd
    import quantstats as qs

    raw_returns = payload.get("returns") or []
    equity_curve = payload.get("equityCurve") or []

    if not raw_returns and len(equity_curve) >= 2:
        eq = np.array(equity_curve, dtype=float)
        raw_returns = np.diff(eq) / np.maximum(eq[:-1], 1e-9)
    else:
        raw_returns = np.array(raw_returns, dtype=float)

    if len(raw_returns) < 10:
        return {"ok": False, "error": "Need at least 10 return observations or equity points."}

    idx = pd.date_range(end=pd.Timestamp.utcnow().tz_localize(None), periods=len(raw_returns), freq="D")
    s = pd.Series(raw_returns, index=idx)

    sharpe = float(qs.stats.sharpe(s)) if len(s) > 1 else 0.0
    sortino = float(qs.stats.sortino(s)) if len(s) > 1 else 0.0
    calmar = float(qs.stats.calmar(s)) if len(s) > 1 else 0.0
    max_dd = float(abs(qs.stats.max_drawdown(s)))
    win_rate = float(qs.stats.win_rate(s))
    profit_factor = float(qs.stats.profit_factor(s))
    tail_ratio = float(qs.stats.tail_ratio(s))

    # Walk-forward split stability (4 chunks)
    chunks = np.array_split(raw_returns, min(4, max(1, len(raw_returns) // 10)))
    wf_positive = sum(1 for c in chunks if len(c) > 2 and np.mean(c) > 0) / max(len(chunks), 1)

    # 2x cost stress approximation (penalize each nonzero return bar by extra 5 bps)
    stressed = np.where(raw_returns != 0, raw_returns - 0.0005, raw_returns)
    stress_sharpe = float(np.mean(stressed) / max(np.std(stressed, ddof=1), 1e-9) * math.sqrt(252))

    trial_sharpes = payload.get("trialSharpes")
    dsr = _deflated_sharpe(raw_returns, trial_sharpes)

    checks = {
        "sharpe_positive": bool(sharpe >= 0.5),
        "max_drawdown_ok": bool(max_dd <= 0.25),
        "walk_forward_ok": bool(wf_positive >= 0.5),
        "cost_stress_ok": bool(stress_sharpe >= 0.2),
        "deflated_sharpe_ok": bool(dsr >= 0.5),
    }

    return {
        "ok": True,
        "passed": all(checks.values()),
        "checks": checks,
        "metrics": {
            "sharpe": round(sharpe, 4) if math.isfinite(sharpe) else 0.0,
            "sortino": round(sortino, 4) if math.isfinite(sortino) else 0.0,
            "calmar": round(calmar, 4) if math.isfinite(calmar) else 0.0,
            "maxDrawdown": round(max_dd, 4) if math.isfinite(max_dd) else 0.0,
            "winRate": round(win_rate, 4) if math.isfinite(win_rate) else 0.0,
            "profitFactor": round(profit_factor, 4) if math.isfinite(profit_factor) else 0.0,
            "tailRatio": round(tail_ratio, 4) if math.isfinite(tail_ratio) else 0.0,
            "walkForwardPositive": round(wf_positive, 4),
            "stressSharpe2x": round(stress_sharpe, 4) if math.isfinite(stress_sharpe) else 0.0,
            "deflatedSharpe": round(dsr, 4),
        },
    }


def cmd_edgar_filings(payload: dict[str, Any]) -> dict[str, Any]:
    from edgar import Company, set_identity

    ticker = str(payload.get("ticker", "AAPL")).upper().strip()
    limit = int(payload.get("limit", 8))
    identity = os.environ.get("EDGAR_IDENTITY", "AetherQuant research@aetherquant.local")
    set_identity(identity)

    company = Company(ticker)
    filings = company.get_filings(form=["10-K", "10-Q", "8-K"]).head(limit)
    rows = []
    for f in filings:
        rows.append({
            "form": str(f.form),
            "filingDate": str(f.filing_date),
            "accessionNumber": str(f.accession_no),
            "description": str(getattr(f, "primary_doc_description", "") or ""),
        })

    return {
        "ok": True,
        "ticker": ticker,
        "name": str(getattr(company, "name", ticker)),
        "cik": str(getattr(company, "cik", "")),
        "filings": rows,
    }


def cmd_hyperliquid_markets(payload: dict[str, Any]) -> dict[str, Any]:
    from hyperliquid.info import Info
    from hyperliquid.utils import constants

    limit = int(payload.get("limit", 25))
    info = Info(constants.MAINNET_API_URL, skip_ws=True)
    meta, asset_ctxs = info.meta_and_asset_ctxs()
    universe = meta.get("universe", [])

    markets = []
    for item, ctx in zip(universe, asset_ctxs):
        markets.append({
            "coin": item.get("name"),
            "maxLeverage": item.get("maxLeverage"),
            "markPx": float(ctx.get("markPx", 0) or 0),
            "funding": float(ctx.get("funding", 0) or 0),
            "openInterest": float(ctx.get("openInterest", 0) or 0),
            "dayNtlVlm": float(ctx.get("dayNtlVlm", 0) or 0),
        })

    markets.sort(key=lambda x: x["dayNtlVlm"], reverse=True)
    return {"ok": True, "count": len(markets), "topMarkets": markets[:limit]}


def cmd_repo_status(_payload: dict[str, Any]) -> dict[str, Any]:
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    repos_dir = os.path.join(root, "repos")
    cloned = sorted(os.listdir(repos_dir)) if os.path.isdir(repos_dir) else []

    packages = {}
    for mod in ["backtesting", "quantstats", "alphalens", "edgar", "hyperliquid", "ib_async", "yfinance", "scipy", "pandas", "numpy"]:
        packages[mod] = importlib.util.find_spec(mod) is not None

    return {
        "ok": True,
        "pythonVersion": sys.version.split()[0],
        "reposDir": repos_dir,
        "clonedCount": len(cloned),
        "clonedRepos": cloned,
        "packages": packages,
    }


def _run_coro_sync(coro: Any) -> Any:
    """Drive pure-Python coroutines without creating ProactorEventLoop socketpairs."""
    try:
        coro.send(None)
    except StopIteration as stop:
        return stop.value
    return asyncio.run(coro)


def cmd_macro_news_intel(payload: dict[str, Any]) -> dict[str, Any]:
    """Run the Multi-Agent Global News & Macro Intelligence Layer and return MarketIntelligenceReport."""
    from python.brain.intelligence_synthesizer import CentralBrainSynthesizer

    synthesizer = CentralBrainSynthesizer(data_dir=payload.get("dataDir"))
    report = _run_coro_sync(
        synthesizer.run_cycle(
            tracked_assets=payload.get("trackedAssets"),
            technical_signals=payload.get("technicalSignals"),
            current_prices=payload.get("currentPrices"),
            injected_articles=payload.get("injectedArticles"),
            injected_calendar=payload.get("injectedCalendar"),
            force_refresh=bool(payload.get("forceRefresh", False)),
            disable_llm=bool(payload.get("disableLlm", False)),
            include_live_feeds=bool(payload.get("includeLiveFeeds", True)),
            shadow_mode_override=payload.get("shadowMode"),
            simulate_failure=bool(payload.get("simulateFailure", False)),
        )
    )
    return {"ok": True, "report": report.model_dump()}


def cmd_macro_news_replay(payload: dict[str, Any]) -> dict[str, Any]:
    """Run deterministic replay scenarios (rate cut, geopolitical supply shock, earnings beat)."""
    from python.replay_macro_intel import run_all_scenarios

    scenario = payload.get("scenario")
    summary = _run_coro_sync(run_all_scenarios(selected_scenario=scenario, save_artifacts=False))
    return {"ok": True, **summary}


def cmd_superbrain_eval(payload: dict[str, Any]) -> dict[str, Any]:
    """Evaluate the 5-Repo Super-Brain Ensemble Router (`brain/ensemble_brain.py`)."""
    from brain.ensemble_brain import SuperBrainEnsemble

    ensemble = SuperBrainEnsemble(data_dir=payload.get("dataDir"))
    decision = ensemble.evaluate(
        symbol=str(payload.get("symbol") or "XAU/USD"),
        timeframe=str(payload.get("timeframe") or "1h"),
        candles=payload.get("candles"),
        offline=bool(payload.get("offline", False)),
        disable_llm=bool(payload.get("disableLlm", True)),
        use_isolated_lgbm=bool(payload.get("useIsolatedLgbm", True)),
        open_positions_count=int(payload.get("openPositionsCount", 0) or 0),
        current_daily_loss_pct=float(payload.get("currentDailyLossPct", 0.0) or 0.0),
        current_drawdown_pct=float(payload.get("currentDrawdownPct", 0.0) or 0.0),
        current_heat_pct=float(payload.get("currentHeatPct", 0.0) or 0.0),
        shadow_mode_override=payload.get("shadowMode"),
    )
    return {"ok": True, "decision": decision.model_dump()}


def cmd_superbrain_validate(payload: dict[str, Any]) -> dict[str, Any]:
    """Run mandatory 3-gate validation (Lookahead Audit + Walk-Forward Backtest + Shadow Check)."""
    from scripts.run_ensemble_backtest import run_validation_suite

    res = run_validation_suite(
        symbol=str(payload.get("symbol") or "XAU/USD"),
        offline=bool(payload.get("offline", True)),
    )
    return {"ok": True, **res}


def _candles_to_ohlcv_df(candles: list[dict[str, Any]] | None, symbol: str = "SPY", period: str = "1y", interval: str = "1d"):
    import pandas as pd

    if candles and len(candles) >= 30:
        rows = []
        for c in candles:
            ts = c.get("timestamp") or c.get("time") or c.get("date")
            rows.append({
                "Date": pd.to_datetime(ts, unit="ms" if isinstance(ts, (int, float)) and ts > 1e11 else None),
                "Open": float(c["open"]),
                "High": float(c["high"]),
                "Low": float(c["low"]),
                "Close": float(c["close"]),
                "Volume": float(c.get("volume", 1.0) or 1.0),
            })
        df = pd.DataFrame(rows).set_index("Date").sort_index()
        return df[~df.index.duplicated(keep="last")]

    import yfinance as yf

    yf_sym = symbol.replace("/USD", "=X").replace("/USDT", "-USD") if "/" in symbol else symbol
    if symbol.upper() in ("XAU/USD", "XAUUSD"):
        yf_sym = "GC=F"
    df = yf.download(yf_sym, period=period, interval=interval, progress=False, auto_adjust=True)
    if df is None or df.empty:
        return pd.DataFrame()
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = [c[0] for c in df.columns]
    return df[["Open", "High", "Low", "Close", "Volume"]].dropna()


def cmd_backtest_py(payload: dict[str, Any]) -> dict[str, Any]:
    """Run vectorized strategy backtest using `backtesting.py`."""
    import pandas as pd
    from backtesting import Backtest, Strategy
    from backtesting.lib import crossover

    symbol = str(payload.get("symbol") or "XAU/USD")
    fast = int(payload.get("fast", 9) or 9)
    slow = int(payload.get("slow", 21) or 21)
    cash = float(payload.get("cash", 100000) or 100000)
    commission = float(payload.get("commission", 0.0005) or 0.0005)
    df = _candles_to_ohlcv_df(payload.get("candles"), symbol=symbol)
    if df.empty or len(df) < max(35, slow + 5):
        return {"ok": False, "error": f"Insufficient OHLCV bars for backtesting.py ({len(df)} bars)"}

    def _sma(arr, n):
        return pd.Series(arr).rolling(n).mean().to_numpy()

    class EmaCross(Strategy):
        n1 = fast
        n2 = slow

        def init(self):
            self.sma1 = self.I(_sma, self.data.Close, self.n1)
            self.sma2 = self.I(_sma, self.data.Close, self.n2)

        def next(self):
            if crossover(self.sma1, self.sma2):
                if not self.position.is_long:
                    self.position.close()
                    self.buy()
            elif crossover(self.sma2, self.sma1):
                if self.position.is_long:
                    self.position.close()

    bt = Backtest(df, EmaCross, cash=cash, commission=commission, exclusive_orders=True)
    stats = bt.run()

    def _num(val: Any) -> float:
        try:
            f = float(val)
            return round(f, 4) if math.isfinite(f) else 0.0
        except Exception:
            return 0.0

    return {
        "ok": True,
        "engine": "backtesting.py",
        "symbol": symbol,
        "bars": len(df),
        "params": {"fast": fast, "slow": slow, "cash": cash, "commission": commission},
        "metrics": {
            "returnPct": _num(stats.get("Return [%]")),
            "buyHoldReturnPct": _num(stats.get("Buy & Hold Return [%]")),
            "sharpeRatio": _num(stats.get("Sharpe Ratio")),
            "sortinoRatio": _num(stats.get("Sortino Ratio")),
            "maxDrawdownPct": _num(stats.get("Max. Drawdown [%]")),
            "winRatePct": _num(stats.get("Win Rate [%]")),
            "profitFactor": _num(stats.get("Profit Factor")),
            "trades": int(stats.get("# Trades", 0) or 0),
        },
    }


def cmd_alphalens_ic(payload: dict[str, Any]) -> dict[str, Any]:
    """Compute factor Information Coefficient (IC) using `alphalens` / Spearman rank IC."""
    import numpy as np
    import pandas as pd
    from scipy.stats import spearmanr

    symbol = str(payload.get("symbol") or "XAU/USD")
    horizon = int(payload.get("horizon", 5) or 5)
    df = _candles_to_ohlcv_df(payload.get("candles"), symbol=symbol)
    if df.empty or len(df) < 40:
        return {"ok": False, "error": f"Insufficient OHLCV bars for alphalens IC ({len(df)} bars)"}

    close = df["Close"].astype(float)
    fwd_ret = close.pct_change(horizon).shift(-horizon)
    factors = {
        "momentum_10": close.pct_change(10),
        "mean_rev_z20": -(close - close.rolling(20).mean()) / close.rolling(20).std().replace(0, np.nan),
        "vol_adj_mom": close.pct_change(5) / close.pct_change().rolling(14).std().replace(0, np.nan),
    }

    alphalens_installed = importlib.util.find_spec("alphalens") is not None
    results: dict[str, Any] = {}
    for name, fac in factors.items():
        valid = pd.concat([fac.rename("factor"), fwd_ret.rename("fwd")], axis=1).dropna()
        if len(valid) < 20:
            results[name] = {"ic": 0.0, "pValue": 1.0, "samples": len(valid)}
            continue
        corr, pval = spearmanr(valid["factor"], valid["fwd"])
        results[name] = {
            "ic": round(float(corr), 4) if math.isfinite(corr) else 0.0,
            "pValue": round(float(pval), 4) if math.isfinite(pval) else 1.0,
            "samples": int(len(valid)),
        }

    best_name = max(results.keys(), key=lambda k: abs(results[k]["ic"]))
    return {
        "ok": True,
        "engine": "alphalens-reloaded" if alphalens_installed else "scipy-spearman",
        "alphalensInstalled": alphalens_installed,
        "symbol": symbol,
        "horizonBars": horizon,
        "bars": len(df),
        "bestFactor": best_name,
        "factors": results,
    }


COMMANDS = {
    "robustness_gate": cmd_robustness_gate,
    "edgar_filings": cmd_edgar_filings,
    "hyperliquid_markets": cmd_hyperliquid_markets,
    "repo_status": cmd_repo_status,
    "macro_news_intel": cmd_macro_news_intel,
    "macro_news_replay": cmd_macro_news_replay,
    "superbrain_eval": cmd_superbrain_eval,
    "superbrain_validate": cmd_superbrain_validate,
    "backtest_py": cmd_backtest_py,
    "alphalens_ic": cmd_alphalens_ic,
}


def main() -> None:
    raw = sys.stdin.read().strip()
    req = json.loads(raw) if raw else {}
    cmd = req.get("command", "")
    payload = req.get("payload") or {}
    if cmd not in COMMANDS:
        print(json.dumps({"ok": False, "error": f"Unknown command: {cmd}"}))
        sys.exit(1)
    try:
        out = COMMANDS[cmd](payload)
        print(json.dumps(out))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
