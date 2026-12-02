# Changelog

## 2026-12-02 — Institutional Upgrade
- Audited `paper_state.json` and fixed inverted R:R (`breakEvenR: 1.2`, `partialTpR: 1.6`, `maxOpenPositions: 1`, `minSetupConfidence: 65`).
- Added single-pass `SharedMarketContext`, 7-class `MarketRegimeReport`, PDH/PDL/PWH/PWL liquidity sweeps, and symmetrical `EmaVwapLiquidityStrategy`.
- Expanded council from 6 to **15 specialized agents** + **10 strategy families** (`OpportunityRankingEngine`) + `NewsIntelligenceAnalyzer`.
- Built **Continuous Learning Engine** (`AgentMemoryStore`, `PostTradeAnalyzer`, `ChampionChallengerOptimizer`, `ContinuousLearningCoordinator`) + AI Learning Center UI.
- Upgraded **Chat Assistant** (`nluMemory.ts`, `chatTools.ts`, `chatAgent.ts`, `/api/chat/stream`, Markdown tables, asset cards).
- Built **IncrementalPortfolioEngine** (O(1) mark-price updates), `PerformanceMonitor` (`/api/system/performance`), and IST (`Asia/Kolkata`) TradingView-style chart sizing.
- Upgraded **Telegram Notifications** (`telegramTemplates.ts`) with institutional open/close/partial/daily reports and deduplication.
- Added `maxWeeklyLossPercent` (`5.0%`) to `RiskManager`.
