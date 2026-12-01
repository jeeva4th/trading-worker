import { DEFAULT_STRATEGY_SETTINGS, Strategy, StrategyId, StrategySettings } from '../types';
import { EmaVwapLiquidityStrategy } from './emaVwapLiquidityStrategy';
import { AdaptiveRegimeStrategy } from './adaptiveRegimeStrategy';
import { TrendFollowingStrategy } from './trendFollowing';
import { MeanReversionStrategy } from './meanReversion';
import { QuantEnsembleStrategy } from './ensembleStrategy';
import { AlphaQuantStrategy } from './alphaTrendStrategy';
import { MultiAgentCouncilStrategy } from '../agents/tradingCouncil';

export interface StrategyMeta {
  id: StrategyId;
  name: string;
  description: string;
}

export const STRATEGY_CATALOG: StrategyMeta[] = [
  {
    id: 'multi_agent_council',
    name: 'Multi-Agent Quant Council (5 Agents · 6 Models)',
    description: '5 collaborative AI quant agents (Regime Sentinel, Structure/SMC, 6-Model Alpha, Kalman Flow, Risk Critic) voting with regime-adaptive weights.'
  },
  {
    id: 'alpha_quant',
    name: 'Alpha Quant Pro (Long/Short + Supertrend + RVOL)',
    description: 'Bidirectional trend-pullback, liquidity-sweep, and ranging engine with Supertrend, MACD, ADX, and RVOL.'
  },
  {
    id: 'ema_vwap_liquidity',
    name: 'EMA VWAP Liquidity Reaction Model',
    description: 'Sweeps Sell-Side/Buy-Side liquidity, confirms VWAP institutional reaction, and aligns with EMA bias.'
  },
  {
    id: 'ensemble',
    name: 'Multi-Model Quant Ensemble (RVOL + Confluence)',
    description: 'Consensus engine blending Liquidity/VWAP, Adaptive ADX Regime, Trend Momentum, Reversion, and Relative Volume.'
  },
  {
    id: 'adaptive',
    name: 'Adaptive Regime (ADX + 200 EMA + ATR)',
    description: 'Classifies Trend vs Range vs Chop using ADX and 200 EMA; protects capital in chop.'
  },
  {
    id: 'trend',
    name: 'EMA Trend-Following + RSI Momentum',
    description: 'EMA 9/21 crossover filtered by RSI momentum and ATR stop/target.'
  },
  {
    id: 'reversion',
    name: 'Bollinger Bands + RSI Mean Reversion',
    description: 'Captures oversold bounces at lower Bollinger Band with RSI confirmation.'
  }
];

export function createStrategy(
  id: StrategyId = 'ema_vwap_liquidity',
  settings: Partial<StrategySettings> = {}
): Strategy {
  const merged = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
  switch (id) {
    case 'multi_agent_council':
      return new MultiAgentCouncilStrategy(merged);
    case 'alpha_quant':
      return new AlphaQuantStrategy(merged);
    case 'ensemble':
      return new QuantEnsembleStrategy(merged);
    case 'adaptive':
      return new AdaptiveRegimeStrategy(14, merged.macroEmaPeriod, merged.fastEmaPeriod, merged.slowEmaPeriod, merged.requireClosedCandle !== false);
    case 'trend':
      return new TrendFollowingStrategy(merged.fastEmaPeriod, merged.slowEmaPeriod, 14, merged.requireClosedCandle !== false);
    case 'reversion':
      return new MeanReversionStrategy(20, 2, 14, merged.requireClosedCandle !== false);
    case 'ema_vwap_liquidity':
    default:
      return new EmaVwapLiquidityStrategy(merged);
  }
}

export {
  MultiAgentCouncilStrategy,
  AlphaQuantStrategy,
  EmaVwapLiquidityStrategy,
  QuantEnsembleStrategy,
  AdaptiveRegimeStrategy,
  TrendFollowingStrategy,
  MeanReversionStrategy
};
