# Strategy Registry

Implemented in `src/engine/opportunityRanker.ts` and `src/strategies/`:

1. `TREND_FOLLOWING` — EMA 9>20>50, ADX >= 21, VWAP alignment, MACD slope, RVOL >= 0.65x.
2. `TREND_PULLBACK` — Trend stack + EMA20 or unmitigated FVG reclaim/rejection.
3. `LIQUIDITY_SWEEP` — Confirmed SSL/BSL/PDH/PDL/PWH/PWL sweep + displacement/volume reaction.
4. `BREAKOUT_RETEST` — Confirmed BOS/CHoCH + RVOL >= 1.15x + VWAP alignment.
5. `MOMENTUM_CONTINUATION` — Strong candle body (>= 55% range), prior bar high/low break, RVOL >= 1.15x.
6. `MEAN_REVERSION` — `SIDEWAYS` regime + VWAP $\pm 1.5\sigma$ band bounce/rejection + RSI filter.
7. `VOLATILITY_EXPANSION` — `BREAKOUT` regime + ATR >= 55th percentile + RVOL >= 1.15x.
8. `VWAP_REVERSAL` — Fresh Session VWAP cross + MACD histogram confirmation.
9. `OPENING_RANGE_BREAKOUT` — Active session (`NSE_ACTIVE`, `LONDON`, `LDN_NY_OVERLAP`, `NEW_YORK`) range break + RVOL >= 1.15x.
10. `SR_REACTION` — Clustered swing Support/Resistance bounce/rejection + candlestick confirmation.

Legacy standalone strategies preserved in `src/strategies/`: `alpha_quant`, `ema_vwap_liquidity` (now symmetrical LONG/SHORT), `ensemble`, `adaptive`, `trend`, `reversion`.

Historically proven standalone quant strategies in `src/strategies/`:
1. `turtle_donchian` — Turtle Donchian 20/10 Breakout (CTA trend-following, 2N ATR stop, ADX & macro EMA filter).
2. `dual_momentum` — Dual Time-Series Momentum (ROC 20/60 + EMA 20/50/200 + MACD slope + RVOL).
3. `connors_rsi2` — Connors RSI-2 Macro Pullback (extreme RSI(2) pullbacks strictly aligned with 200 EMA trend).
4. `keltner_squeeze` — Bollinger-Keltner Volatility Squeeze (BB inside KC compression + high-RVOL expansion).
5. `dual_thrust` — Dual Thrust Volatility Breakout (adaptive N-bar range expansion + VWAP + ADX + RVOL).
