# Trading Rules — AetherQuant

Written rules for setup grading, entry, risk, and discipline. These rules exist
to control risk and measure edge honestly — they do not promise profit, and no
backtest or paper result guarantees future returns. **Paper trading is the
default. Live trading stays off** until the Phase 12 paper sample (below) is
complete and reviewed.

## Setup grades and sizing

Every setup is graded before entry. Grade decides whether it may trade at all
and at what size. Base risk is **≤ 0.5% of equity per trade** (default);
grade multipliers scale that base, never above it.

| Grade | Meaning | Action | Size |
| --- | --- | --- | --- |
| **A+** | All pillars pass: HTF bias aligned, key level, session/vol/news gates green, order-flow confirmation present, clean retest entry, R:R ≥ 2 after costs | Trade | 1.0× base risk |
| **A** | All pillars pass except order flow is neutral (not against); R:R ≥ 2 after costs | Trade | 0.5× base risk |
| **B** | One pillar missing or marginal (e.g. mid-range location, weak session) | **No trade** — shadow-journal it | 0 |
| **C** | Two+ pillars missing, counter-trend without a level, or any hard gate failed | **No trade** — shadow-journal it | 0 |

- **Order flow is required for A+.** No order-flow confirmation (absorption,
  delta shift, or equivalent) means the setup caps at A, however clean it looks.
- B/C setups are never "small size" trades. They go to the shadow journal so
  their would-be expectancy is measured (false-negative check) instead of paid for.
- If you cannot state the grade and the pillars passed in one line, it is a C.

## Entry: retest, not chase

- Enter on the **retest** of the broken level / zone after displacement, with a
  confirmation candle. Do not chase the initial impulse or market-enter mid-move.
- Stop goes beyond the invalidation point of the retest structure, sized so
  risk ≤ 0.5% (× grade and drawdown multipliers). If the stop distance makes
  round-trip costs a large fraction of 1R, skip the trade.
- Minimum planned R:R is **2.0 after fees/slippage/spread**. Below that, no trade.

## Gates (any failure = no trade, shadow-journal with reason)

- **Session gate:** only trade the instrument's liquid sessions (e.g. London /
  New York overlap for gold and majors). Dead-session setups are shadowed.
- **Volatility gate:** skip when realized vol is far outside its normal band —
  too quiet (costs eat the edge) or disorderly (stops are noise).
- **News gate:** no new entries into scheduled high-impact releases for the
  instrument's currencies; wait for the post-release structure to form.
- **Correlation cap:** correlated instruments count as one bet. Combined open
  risk across a correlation cluster (e.g. gold + silver, BTC + ETH) may not
  exceed the single-trade risk budget for the highest grade in the cluster.

## Exits are pre-committed

- Stop loss and take profit are set at entry, before the trade can argue back.
- **Never widen the stop loss.** Ever. A stop that feels wrong is information
  for the journal, not a reason to move it.
- **Never average a loser.** No adding to a position that is underwater; adds
  are only for winners per a pre-written plan, within the original risk budget.
- Partial profits / break-even moves follow the pre-written plan only — no
  improvising exits mid-trade.

## Daily discipline

- **Daily cap: 3 trades.** After 3, done for the day regardless of P&L.
- **Revenge cooldown:** after **2 consecutive losses**, pause **60 minutes**
  before any new entry. No exceptions for "perfect" setups — shadow them.
- Daily loss limit and portfolio-heat caps in `RISK_POLICY.md` still apply;
  whichever limit hits first wins.

## Drawdown size cuts

Size scales down with weekly drawdown and stays cut until recovery:

| Weekly P&L | Size multiplier |
| --- | --- |
| Better than −3% | 1.0× |
| −3% to −6% | 0.5× |
| −6% or worse | 0.25× |

Multipliers stack with grade sizing (A at half size in a −4% week = 0.25× base)
and never exceed 1.0×. No martingale, no "win it back" sizing.

## Expectancy buckets and auto-disable

- Every closed trade is tagged `setupFamily | grade | session` and recorded in
  the expectancy tracker (`src/engine/expectancyTracker.ts`) with realized R
  and MFE/MAE where available.
- A bucket **auto-disables** at **≥ 30 closed trades** with **expectancy < 0R**
  or **profit factor < 1**. Smaller samples never disable — they are noise.
- Disabled-bucket setups are shadow-journaled, not traded. Manual re-enable is
  allowed after a documented review; the bucket then runs a 10-trade probation
  and re-disables if those trades are still negative.
- Review bucket expectancy, win rate, profit factor, and capture ratio
  (realized vs MFE) weekly. A bucket that cannot show positive expectancy on
  paper does not get real money.

## Shadow journal

- Every B/C setup, disabled-bucket setup, and gate-rejected setup is journaled
  with entry/stop/target and the reason it was skipped, then scored against
  subsequent bars (same-bar TP+SL counts as SL — conservative).
- Shadow expectancy by grade/reason is the false-negative measure: if skipped
  B setups show strong positive expectancy over a real sample, the grading
  rules get reviewed — with data, not FOMO.

## Paper first: Phase 12 gate

- **Phase 12: 100–200 paper trades** under these exact rules before any
  live-readiness review. No live trading, no real-money execution, and no
  size increases before that sample exists and bucket expectancy is positive.
- Paper results are evidence, not a promise: slippage, fills, and psychology
  differ live. The review decides; the rules do not auto-promote to live.
