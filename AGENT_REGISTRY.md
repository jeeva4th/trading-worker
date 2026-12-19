# Agent Registry (15 Specialized Agents)

| # | Agent | Department | Module | Core Responsibility |
| --- | --- | --- | --- | --- |
| 1 | Market Structure Analyst | Market Intelligence | `tradingCouncil.ts` | HH/HL, LH/LL, BOS, CHoCH, consolidation, HTF bias |
| 2 | Liquidity Intelligence | Market Intelligence | `tradingCouncil.ts` | SSL/BSL, PDH/PDL, PWH/PWL, sweep reaction confirmation |
| 3 | Technical Analyst | Market Intelligence | `tradingCouncil.ts` | VWAP, EMA 9/20/50/200, RSI, MACD, FVG, Volume Profile |
| 4 | Price Action Specialist | Market Intelligence | `tradingCouncil.ts` | Rejection candles, retests, false breakouts, SL/TP |
| 5 | Risk Management Specialist | Trading Operations | `tradingCouncil.ts` | **Veto authority**, sizing, 1:2+ R:R, daily/weekly limits |
| 6 | Strategy Director | Trading Operations | `tradingCouncil.ts` | Synthesizes signals, resolves conflicts, BUY/SELL/WAIT |
| 7 | Financial News Intelligence | Research Intelligence | `specializedAgents.ts` | Credibility, freshness, dedup, priced-in & PA check |
| 8 | Macroeconomic Intelligence | Research Intelligence | `specializedAgents.ts` | Rates, inflation, USD/liquidity regime cross-asset impact |
| 9 | Volume & Order Flow | Opportunity Intelligence | `specializedAgents.ts` | RVOL, bar close pressure, absorption wick proxies |
| 10 | Multi-Timeframe Analyst | Market Intelligence | `specializedAgents.ts` | HTF alignment & conflict detection |
| 11 | Market Regime Detector | Market Intelligence | `specializedAgents.ts` | 7-class regime & strategy profile routing |
| 12 | Correlation & Asset Intel | Opportunity Intelligence | `specializedAgents.ts` | Bucket exposure (`PRECIOUS_METALS`, `INDIA_EQUITIES`, `CRYPTO_RISK`, `FOREX_G10`) |
| 13 | Trade Opportunity Scanner | Opportunity Intelligence | `specializedAgents.ts` | Evaluates 10 strategy families via `OpportunityRankingEngine` |
| 14 | Trade Exit Specialist | Trading Operations | `specializedAgents.ts` | Regime-adaptive trailing ATR, partial TP, break-even |
| 15 | Self-Improvement Intel | Learning Intelligence | `specializedAgents.ts` | Post-trade memory, agent IQ, mistake/pattern feedback |

## Skill-to-Agent Bindings (`src/agents/skillRegistry.ts`)
- **Market Structure Analyst**: `smc`, `technical-analyst`, `channel-trading`, `triangle-patterns`, `wedge-patterns`
- **Liquidity Intelligence**: `smc`, `double-top-bottom`, `head-and-shoulders`
- **Technical Analyst**: `technical-analyst`, `channel-trading`, `cup-and-handle`, `flag-pennant`, `triangle-patterns`, `wedge-patterns`, `uptrend-analyzer`
- **Price Action Specialist**: `candlestick`, `smc`, `double-top-bottom`, `head-and-shoulders`, `flag-pennant`, `wedge-patterns`
- **Strategy Director**: `technical-analyst`, `market-breadth-analyzer`, `market-top-detector`, `uptrend-analyzer`, `mit-trader`
- **Market Regime Detector**: `market-breadth-analyzer`, `uptrend-analyzer`, `market-top-detector`, `breadth-chart-analyst`
- **Volume & Order Flow**: `technical-analyst`, `market-top-detector`, `smc`
- **Multi-Timeframe Analyst**: `technical-analyst`, `channel-trading`, `smc`
- **Trade Opportunity Scanner**: `cup-and-handle`, `flag-pennant`, `triangle-patterns`, `wedge-patterns`, `double-top-bottom`, `head-and-shoulders`, `channel-trading`, `candlestick`, `smc`
- **Risk Management Specialist**: `ml4t-kill-switch`, `ml4t-position-sizing`, `ml4t-cost-model`
- **Self-Improvement Intel**: `ml4t-walk-forward-cv`, `ml4t-cost-model`, `mit-trader`
- **QuantChatAgent**: Dynamically injects matching `.agents/skills/*/SKILL.md` frameworks into LLM & deterministic market briefings (`GET /api/skills`)
