# Project Audit — AetherQuant (`trading-worker`)

**Audit Date:** 2026-12-02  
**Repository:** `C:\Users\Jeeva\trading-worker`  
**Mode:** Paper Trading Default (Real-money execution disabled)

## 1. Existing Architecture & Components
- **Connectors:** `src/connectors/exchange.ts` (CCXT Binance Spot & `XAU/USDT:USDT` Futures), `src/connectors/indianMarket.ts` (NIFTY50, BANKNIFTY, SENSEX, FINNIFTY, NSE/BSE mapping), `src/connectors/wsStream.ts`.
- **Market Intelligence:** `src/intelligence/marketContext.ts` (single-pass shared indicators/structure), `src/intelligence/marketRegime.ts` (7-class regime classifier), `src/intelligence/marketStructure.ts` (BOS/CHoCH, FVG, Volume Profile, PDH/PDL, PWH/PWL, Liquidity Sweeps).
- **Multi-Agent Council:** `src/agents/tradingCouncil.ts` + `src/agents/specializedAgents.ts` (15 specialized agents with Risk Management veto authority).
- **Strategy Laboratory:** `src/engine/opportunityRanker.ts` (10 independent strategy families + expected-value ranking), `src/strategies/*`, `src/engine/backtester.ts` (out-of-sample & walk-forward validation).
- **Risk, Portfolio & Execution:** `src/engine/riskManager.ts` (4 risk profiles, daily/weekly loss limits, portfolio heat, anti-martingale sizing), `src/engine/portfolioEngine.ts` (O(1) incremental mark-price engine), `src/engine/executionEngine.ts` (idempotency, spread/slippage/fee modeling, partial TP, break-even, Chandelier trail), `src/engine/paperTrader.ts`.
- **Learning & Memory:** `src/learning/agentMemory.ts`, `postTradeAnalyzer.ts`, `optimizer.ts`, `learningCoordinator.ts`, `src/analytics/tradeIntelligence.ts`.
- **News, Chat, Dashboard & Telegram:** `src/news/economicNewsEngine.ts`, `newsIntelligence.ts`, `src/analyst/nluMemory.ts`, `chatTools.ts`, `chatAgent.ts`, `src/notifications/telegram.ts`, `telegramTemplates.ts`, `src/monitoring/perfMonitor.ts`, `src/server.ts`, `web/*`.

## 2. Historical Performance Diagnosis (`data/paper_state.json`)
- **Observed Snapshot:** `62` closed trades (`30` wins / `32` losses, **48.39% win rate**), **-$376.95 realized PnL**, **Profit Factor 0.53**, **Equity $9,624.23**.
- **Root Cause 1 — Inverted Realized R:R (`0.57:1`):** Avg win `$14.41` vs avg loss `$25.29`. Earlier defaults (`breakEvenR: 0.85`, `partialTpR: 1.2`) choked winners early while losers hit full stop-loss.
- **Root Cause 2 — Friction & Over-Trading:** `$172.68` in fees alone (~46% of total loss) caused by `3m` timeframe noise, `maxOpenPositions: 6`, and `maxDailyTrades: 1000`.
- **Root Cause 3 — Asymmetric Strategy & Weak Sweep Filters:** `EmaVwapLiquidityStrategy` previously lacked SHORT `stopLoss`/`takeProfit` fields, and sweep detection lacked PDH/PDL/PWH/PWL and reaction confirmation.

## 3. Security & Missing Integrations
- **Security:** No hardcoded API keys or bot tokens in `src/` (all secrets read from `.env` or `data/ai_config.json` / `data/telegram_config.json`). Paper trading is enforced by default.
- **Missing External Feeds (Explicitly Disclosed):**
  - Live Options Chain / Open Interest / Put-Call Ratio / Implied Volatility (not connected in current exchange connectors).
  - Institutional Level-2 Order Book / Tick Delta (Agent 9 uses OHLCV volume/absorption proxies).
  - Live NSE/BSE broker execution (paper-only via Yahoo/public index feeds).

## 4. Performance Bottlenecks Resolved
- **15-Agent Council Cache:** `5.746ms` $\rightarrow$ `0.0043ms` on unchanged bar snapshots.
- **Incremental Portfolio Engine:** `0.0052ms` O(1) mark-price update (`< 1e-9` parity vs reference).
- **`GET /api/live-tick`:** `69.0ms` $\rightarrow$ `45.0ms` via 1800ms kline cache + 1200ms analytics cache + 4s throttled disk persistence.
