# trading-worker

A modular algorithmic trading worker and TradingView web application powered by CCXT, quantitative regime-filtering strategies, and TradingView charting.

## Features

- **Institutional Risk Manager (`src/engine/riskManager.ts`)**:
  - Configurable risk per trade (`0.5%` default), max daily loss (`2.0%` default anchored to daily starting equity), max consecutive losses (`3` with cooldown), max daily trades, daily profit target lock, portfolio heat cap, minimum `1:2` R:R enforcement, and emergency kill switch.
- **Trading Intelligence & Confluence (`src/intelligence/`, `src/engine/confluenceEngine.ts`)**:
  - EMA 9/20/200 alignment, Session VWAP ($\pm 1.5\sigma$), SSL/BSL Liquidity Sweeps, Fair Value Gaps (FVG), Support/Resistance clustering, Volume Profile (`POC`, `VAH`, `VAL`), Swing-Pivot `BOS`/`CHoCH`, Multi-Timeframe bias, and Regime/Volatility/Session filtering.
- **Execution & Order Lifecycle (`src/engine/executionEngine.ts`, `src/engine/costModel.ts`)**:
  - Idempotent duplicate-order prevention, spread + ATR-scaled slippage + exchange fees, partial take-profit, break-even stop shift, and Chandelier ATR trailing stops.
- **Analytics, AI Analyst & Walk-Forward Optimization (`src/analytics/`, `src/analyst/`, `src/engine/backtester.ts`)**:
  - Strategy/Asset/Time-of-day performance attribution, deterministic + optional LLM AI Analyst (read-only relative to RiskManager), and Anchored In-Sample -> Out-of-Sample Walk-Forward Optimization.
- **Red-and-Black TradingView Terminal & Two-Way Telegram Bot**:
  - WebSocket-backed price/kline streams (`src/connectors/wsStream.ts`), atomic state persistence (`src/utils/logger.ts`), and interactive Telegram commands (`/start`, `/status`, `/balance`, `/positions`, `/pnl`, `/trades`, `/analysis`, `/risk`, `/pause`, `/resume`, `/report`).

## Quick Start

```bash
# Install dependencies
npm install

# Launch the TradingView Web Application + Paper Worker UI (http://localhost:5555)
npm run web

# Run CLI Backtest across all strategies
npm run backtest BTC/USDT 1h

# Start Paper Trading Worker in CLI mode
npm run paper BTC/USDT 1h adaptive
```


## Optional: Order Flow Screener

The `orderflow:*` npm scripts operate on a separate `order-flow-screener/`
checkout that is intentionally not committed to this repo (it is listed in
`.gitignore`). Clone/copy that project into `order-flow-screener/` first;
without it those scripts will fail and the dashboard's Order Flow view stays
offline. Everything else (paper trading, council, backtester, Telegram)
runs without it.
