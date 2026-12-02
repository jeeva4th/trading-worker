# Risk Policy

Enforced deterministically by `src/engine/riskManager.ts` (Agent 5 Veto Authority). LLMs cannot override or modify these limits.

## Configurable Risk Profiles
| Profile | Risk / Trade | Max Daily Loss | Max Portfolio Heat | Min R:R |
| --- | --- | --- | --- | --- |
| `CONSERVATIVE` | `0.25%` | `1.5%` | `1.5%` | `1:2.2` |
| `BALANCED` (Default) | `0.50%` | `2.0%` | `2.0%` | `1:2.0` |
| `AGGRESSIVE` | `0.75%` | `3.0%` | `3.0%` | `1:1.8` |
| `VERY_AGGRESSIVE` | `1.00%` | `4.0%` | `4.0%` | `1:1.6` |

## Mandatory Capital Preservation Rules
- **Default Mode:** Paper Trading only.
- **Max Weekly Loss:** `5.0%` (`maxWeeklyLossPercent`).
- **Max Simultaneous Positions:** `1` default (configurable).
- **Max Consecutive Losses:** `3` $\rightarrow$ automatic `30m` cooldown; anti-martingale `0.75x` size scaling after `2` losses (never increases risk after losses).
- **Cost-to-Risk Guard:** Rejects trades where round-trip fee + slippage + spread exceeds `38%–42%` of stop distance.
