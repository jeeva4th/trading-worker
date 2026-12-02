# Trade Performance Log (Observed Data Only)

**Source:** `data/paper_state.json` (Live Paper Account)

| Metric | Observed Value | Notes |
| --- | --- | --- |
| Current Equity | `$9,624.23` | Starting balance `$10,000.00` |
| Cash Balance | `$3,405.55` | `3` open positions |
| Realized P&L | `-$376.95` | Historical pre-upgrade + transition trades |
| Total Closed Trades | `62` | `30` wins / `32` losses |
| Win Rate | `48.39%` | |
| Profit Factor | `0.53` | |
| Average Win / Loss | `$14.41` / `$25.29` | Realized R:R `0.57:1` (target `>= 2.0:1` post-upgrade) |
| Total Fees Paid | `$172.68` | ~46% of realized loss from `3m` over-trading |

## Synthetic Multi-Regime Validation Backtest (440 Hourly Bars, `BTC/USDT`)
- **Baseline (`EmaVwapLiquidityStrategy`)**: 14 trades | 78.57% WR | PF 3.28 | Net `+$169.47` | Expectancy `$12.10` | MaxDD `0.41%`
- **Upgraded 15-Agent Multi-Strategy**: 10 trades | 80.00% WR | PF 3.93 | Net `+$198.17` | Expectancy `$19.82` | MaxDD `0.59%`
