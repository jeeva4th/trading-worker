# System Architecture

```
Market Data (ExchangeConnector / WS / FastKlines)
  │
  ▼
SharedMarketContext (Single-pass EMA 9/20/50/200, VWAP, RSI, MACD, ATR, ADX, BOS/CHoCH, Sweeps, FVG, VP)
  │
  ├──► Specialist Agents (1–4, 7–15) + NewsIntelligenceAnalyzer
  ├──► OpportunityRankingEngine (10 Strategy Families → Expected Value R)
  │
  ▼
Agent 6 — Strategy Director (Conflict Resolution, BUY / SELL / WAIT)
  │
  ▼
Agent 5 — Risk Management Specialist (Absolute Veto: Daily/Weekly Loss, Heat, 1:2+ R:R, Max Positions)
  │
  ▼
ExecutionEngine (Idempotency, Spread/Slippage/Fees, Partial TP, Break-Even, Chandelier Trail)
  │
  ├──► IncrementalPortfolioEngine (O(1) Mark-Price Valuation + Full Reconciliation)
  ├──► ContinuousLearningCoordinator (AgentMemoryStore + PostTradeAnalyzer + Champion/Challenger)
  └──► TelegramNotifier (Institutional HTML Templates) + Web Dashboard + Streaming Chat Assistant
```
