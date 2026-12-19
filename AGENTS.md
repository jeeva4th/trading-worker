# AGENTS.md

## Repository Overview
`trading-worker` (**AetherQuant**) is an automated trading bot and live TradingView quantitative dashboard powered by CCXT, Session VWAP + Liquidity Reaction models, and real-time SSE streaming.

## Architecture & Roles
- **Thinker (AGY)**: Analyzes market regimes, liquidity pools, risk rules, and task specs.
- **Builder (Freebuff)**: Implements strategy code, exchange connectors, indicators, and dashboard UI.

## Installed Project Skills (`.agents/skills/`)
- `ml4t-cost-model` — Transaction costs, slippage, and market impact modeling (`ml4t/skills`)
- `ml4t-position-sizing` — Volatility targeting and risk-budget sizing (`ml4t/skills`)
- `ml4t-kill-switch` — Automated risk limits and circuit breakers (`ml4t/skills`)
- `ml4t-walk-forward-cv` — Temporal walk-forward validation (`ml4t/skills`)
- `systematic-debugging` — Root-cause debugging workflow (`obra/superpowers`)
- `verification-before-completion` — Mandatory verification before claiming completion (`obra/superpowers`)
- `frontend-design` — Modern frontend UI craftsmanship (`anthropics/skills`)
- `channel-trading` — Ascending, descending, and horizontal channel trading (`SKE-Labs/agent-trading-skills`)
- `cup-and-handle` — Cup-and-handle breakout geometry and measured-move testing (`SKE-Labs/agent-trading-skills`)
- `double-top-bottom` — Double and triple top/bottom reversal patterns (`SKE-Labs/agent-trading-skills`)
- `flag-pennant` — Flag and pennant continuation shapes (`SKE-Labs/agent-trading-skills`)
- `head-and-shoulders` — Head-and-shoulders and inverse pattern testing (`SKE-Labs/agent-trading-skills`)
- `triangle-patterns` — Ascending, descending, and symmetrical triangle breakouts (`SKE-Labs/agent-trading-skills`)
- `wedge-patterns` — Rising and falling wedge boundary resolutions (`SKE-Labs/agent-trading-skills`)
- `technical-analyst` — Systematic trend, S/R, MA, volume, chart patterns & probabilistic scenario framework (`tradermonty/claude-trading-skills`)
- `market-breadth-analyzer` — 6-component market breadth health & participation scoring (`tradermonty/claude-trading-skills`)
- `uptrend-analyzer` — Uptrend participation ratios, sector rotation & exposure guidance (`tradermonty/claude-trading-skills`)
- `market-top-detector` — O'Neil Distribution Days, leading stock deterioration & defensive rotation risk (`tradermonty/claude-trading-skills`)
- `breadth-chart-analyst` — S&P 500 200-DMA breadth & uptrend stock ratio chart interpretation (`tradermonty/claude-trading-skills`)
- `candlestick` — 13-pattern directional candlestick composite signal engine (`HKUDS/Vibe-Trading`)
- `smc` — Smart Money Concepts (BOS, CHoCH, FVG, Order Blocks, Liquidity) signal framework (`HKUDS/Vibe-Trading`)
- `pre-trade-discipline-gate` — Offline pre-entry checklist blocking planless, extended, or revenge trades (`tradermonty/claude-trading-skills`)
- `position-sizer` — Fixed Fractional, ATR-based, and Quarter-Kelly position sizing calculator (`tradermonty/claude-trading-skills`)
- `drawdown-circuit-breaker` — Daily/weekly loss lockout & new-entry risk gating (`tradermonty/claude-trading-skills`)
- `exposure-coach` — Net exposure posture (`FULL_ENTRY` / `REDUCED_EXPOSURE` / `CASH_PRIORITY`) (`tradermonty/claude-trading-skills`)
- `vcp-screener` — Volatility Contraction Pattern (VCP) breakout entry screening (`tradermonty/claude-trading-skills`)
- `stop-loss-strategies`, `trailing-stops`, `risk-reward-ratio`, `position-sizing`, `fibonacci-trading`, `multi-timeframe-analysis`, `rsi-divergence`, `nse-trading-toolkit`, `technical-analysis` (`Bhala-Srinivash/nse-trading-skills`)
- `smc-ict-liquidity`, `market-microstructure`, `liquidation-heatmap`, `execution-model` (`HKUDS/Vibe-Trading`)
- `crypto-regime-analyzer`, `exit-manager` (`tradermonty/claude-trading-skills`)
- `quant-backtest-guard` (`Tomsabay/quant-backtest-guard`)

> Runtime integration: `src/agents/skillRegistry.ts` dynamically loads `.agents/skills/*/SKILL.md` and binds market, pattern, and trade-entry skills to `MultiAgentTradingCouncil`, `PatternAnalyzer`, `TradeEntryToolkit` (`src/engine/tradeEntryToolkit.ts`), `QuantChatAgent`, `GET /api/skills`, and `GET/POST /api/trade/entry-plan`.

## Development Commands
- Install: `npm install`
- Build: `npm run build`
- Live Dashboard: `npm run web` (`http://localhost:5556`)
- Backtest: `npm run backtest XAU/USD 1h`
- Analyze URL/Ticker: `npm run analyze "OANDA:XAUUSD" 1h`
- Test: `npm test`
