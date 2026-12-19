import { Candle, DEFAULT_STRATEGY_SETTINGS, Strategy, StrategyId, StrategySettings, TradeRecord, TradeSignal } from '../types';
import { EmaVwapLiquidityStrategy } from './emaVwapLiquidityStrategy';
import { AdaptiveRegimeStrategy } from './adaptiveRegimeStrategy';
import { TrendFollowingStrategy } from './trendFollowing';
import { MeanReversionStrategy } from './meanReversion';
import { QuantEnsembleStrategy } from './ensembleStrategy';
import { AlphaQuantStrategy } from './alphaTrendStrategy';
import { IfvgInversionStrategy } from './ifvgStrategy';
import { OrderBlockBosStrategy } from './orderBlockBosStrategy';
import { OrbVwapStrategy } from './orbVwapStrategy';
import { SmcConfluenceStrategy } from './smcConfluenceStrategy';
import { TurtleDonchianStrategy } from './turtleDonchianStrategy';
import { DualMomentumStrategy } from './dualMomentumStrategy';
import { ConnorsRsi2Strategy } from './connorsRsi2Strategy';
import { KeltnerSqueezeStrategy } from './keltnerSqueezeStrategy';
import { DualThrustStrategy } from './dualThrustStrategy';
import { OrderFlowFootprintStrategy } from './orderFlowFootprintStrategy';
import { MultiAgentCouncilStrategy } from '../agents/tradingCouncil';
import { SniperOrderflowSmcStrategy } from './sniperOrderflowSmcStrategy';

export interface Signal {
  conviction: number; // [-1, +1] belief strength
  thesis: string; // Human-readable rationale
  side: 'LONG' | 'SHORT' | 'NEUTRAL'
  entryPrice: number
  stopLoss?: number
  takeProfit?: number
  regime?: string
}

export interface AlphaModel {
  name: string;
  predict(ticker: string, date: string, dataClient: any): Signal;
  analyze(candles: Candle[]): TradeSignal;
}

export interface StrategyMeta {
  id: StrategyId;
  name: string;
  description: string;
}

export const STRATEGY_CATALOG: StrategyMeta[] = [
  {
    id: 'sniper_orderflow_smc',
    name: 'Sniper 4-Stage OrderFlow + SMC (>= 2.2R)',
    description: '4-Stage deterministic state machine: Regime/Location Gate -> Liquidity Sweep -> Order Flow Confirmation -> MSS Displacement Limit Retest with >= 2.2R net-of-cost filter.'
  },
  {
    id: 'multi_agent_council',
    name: 'Multi-Agent Quant Council (15 Agents · 10 Models)',
    description: '15 collaborative AI quant agents (Regime Sentinel, Structure/SMC, Order Flow Footprint, Alpha, Kalman Flow, Risk Critic) voting with regime-adaptive weights.'
  },
  {
    id: 'orderflow_footprint',
    name: 'Order Flow Footprint + CVD + Value Area Model',
    description: 'Institutional footprint model combining Stacked Imbalances, Absorption, Delta Divergence, Session POC/VAH/VAL, VWAP, and Volume Z-Score.'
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
    id: 'ifvg_inversion',
    name: 'IFVG Inversion + Liquidity Model',
    description: 'Detects Inversion Fair Value Gaps (mitigated opposing FVGs flipping polarity) with VWAP and RVOL confirmation.'
  },
  {
    id: 'orderblock_bos',
    name: 'Order Block + BOS/CHoCH Model',
    description: 'Enters on institutional Order Block retests aligned with confirmed Break of Structure or Change of Character.'
  },
  {
    id: 'orb_vwap',
    name: 'Range Breakout + VWAP + Volume Profile',
    description: 'High-RVOL range breakouts confirmed by Session VWAP, ADX, and Volume Profile POC.'
  },
  {
    id: 'smc_confluence',
    name: 'SMC Sweep + FVG + Structure Confluence',
    description: 'Multi-factor Smart Money Concepts confluence combining Liquidity Sweeps, BOS/CHoCH, FVG, and Volume Profile.'
  },
  {
    id: 'turtle_donchian',
    name: 'Turtle Donchian 20/10 Breakout',
    description: 'Classic CTA 20-bar Donchian breakout with macro EMA filter, ADX trend confirmation, and 2N ATR stops.'
  },
  {
    id: 'dual_momentum',
    name: 'Dual Time-Series Momentum (TSMOM)',
    description: 'Multi-horizon ROC(20/60) time-series momentum aligned with EMA 20/50/200, MACD slope, and RVOL.'
  },
  {
    id: 'connors_rsi2',
    name: 'Connors RSI-2 Macro Pullback',
    description: 'Extreme short-term RSI(2) pullback mean-reversion filtered strictly in the direction of the 200 EMA macro trend.'
  },
  {
    id: 'keltner_squeeze',
    name: 'Bollinger-Keltner Volatility Squeeze',
    description: 'Volatility compression (Bollinger inside Keltner) followed by high-RVOL momentum expansion breakout.'
  },
  {
    id: 'dual_thrust',
    name: 'Dual Thrust Volatility Breakout',
    description: 'Adaptive N-bar range expansion breakout from anchor open confirmed by Session VWAP, ADX, and RVOL.'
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
): Strategy | AlphaModel {
  const merged = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
  switch (id) {
    case 'sniper_orderflow_smc':
      return new SniperOrderflowSmcStrategy(merged);
    case 'multi_agent_council':
      return new MultiAgentCouncilStrategy(merged);
    case 'orderflow_footprint':
      return new OrderFlowFootprintStrategy(merged);
    case 'alpha_quant':
      return new AlphaQuantStrategy(merged);
    case 'ensemble':
      return new QuantEnsembleStrategy(merged);
    case 'adaptive':
      return new AdaptiveRegimeStrategy(14, merged.macroEmaPeriod, merged.fastEmaPeriod, merged.slowEmaPeriod, merged.requireClosedCandle !== false, merged);
    case 'trend':
      return new TrendFollowingStrategy(merged.fastEmaPeriod, merged.slowEmaPeriod, 14, merged.requireClosedCandle !== false);
    case 'reversion':
      return new MeanReversionStrategy(20, 2, 14, merged.requireClosedCandle !== false);
    case 'ema_vwap_liquidity':
    default:
      return new EmaVwapLiquidityStrategy(merged);
    case 'ifvg_inversion':
      return new IfvgInversionStrategy(merged);
    case 'orderblock_bos':
      return new OrderBlockBosStrategy(merged);
    case 'orb_vwap':
      return new OrbVwapStrategy(merged);
    case 'smc_confluence':
      return new SmcConfluenceStrategy(merged);
    case 'turtle_donchian':
      return new TurtleDonchianStrategy(merged);
    case 'dual_momentum':
      return new DualMomentumStrategy(merged);
    case 'connors_rsi2':
      return new ConnorsRsi2Strategy(merged);
    case 'keltner_squeeze':
      return new KeltnerSqueezeStrategy(merged);
    case 'dual_thrust':
      return new DualThrustStrategy(merged);
  }
}

export interface QuarantineRecord {
  strategyId: StrategyId;
  quarantinedAt: number;
  rollingExpectancyR: number;
  rollingTrades: number;
  reason: string;
}

/**
 * Phase 5: Strategy Quarantine Registry.
 * Auto-disables any strategy whose rolling 20-trade live expectancy turns negative.
 */
export class StrategyQuarantineRegistry {
  private quarantined = new Map<StrategyId, QuarantineRecord>();

  isQuarantined(id: StrategyId): boolean {
    return this.quarantined.has(id);
  }

  getQuarantined(): QuarantineRecord[] {
    return Array.from(this.quarantined.values());
  }

  getRecord(id: StrategyId): QuarantineRecord | null {
    return this.quarantined.get(id) ?? null;
  }

  quarantine(record: QuarantineRecord): void {
    this.quarantined.set(record.strategyId, record);
  }

  release(id: StrategyId): void {
    this.quarantined.delete(id);
  }

  clear(): void {
    this.quarantined.clear();
  }

  evaluateRollingExpectancy(
    strategyId: StrategyId,
    trades: TradeRecord[],
    window = 20
  ): {
    quarantined: boolean;
    rollingExpectancyR: number;
    sampleSize: number;
    newlyTriggered: boolean;
    record?: QuarantineRecord;
  } {
    const relevant = (trades || []).filter(t => t.strategyId === strategyId).slice(-window);
    if (relevant.length < window) {
      return {
        quarantined: this.isQuarantined(strategyId),
        rollingExpectancyR: 0,
        sampleSize: relevant.length,
        newlyTriggered: false
      };
    }

    let sumR = 0;
    for (const t of relevant) {
      if (typeof t.rMultiple === 'number' && Number.isFinite(t.rMultiple)) {
        sumR += t.rMultiple;
      } else {
        const initRisk = t.initialRisk && t.initialRisk > 0 ? t.initialRisk : Math.abs(t.entryPrice - (t.stopLoss ?? t.entryPrice * 0.99));
        sumR += initRisk > 0 && t.amount > 0 ? t.pnl / (initRisk * t.amount) : (t.pnl >= 0 ? 1 : -1);
      }
    }
    const rollingExpectancyR = Number((sumR / relevant.length).toFixed(3));
    const wasQuarantined = this.isQuarantined(strategyId);

    if (rollingExpectancyR < 0) {
      const record: QuarantineRecord = {
        strategyId,
        quarantinedAt: Date.now(),
        rollingExpectancyR,
        rollingTrades: relevant.length,
        reason: `Rolling ${window}-trade expectancy turned negative (${rollingExpectancyR}R < 0R)`
      };
      this.quarantine(record);
      return {
        quarantined: true,
        rollingExpectancyR,
        sampleSize: relevant.length,
        newlyTriggered: !wasQuarantined,
        record
      };
    }

    return {
      quarantined: wasQuarantined,
      rollingExpectancyR,
      sampleSize: relevant.length,
      newlyTriggered: false
    };
  }
}

export const sharedStrategyQuarantine = new StrategyQuarantineRegistry();

export {
  SniperOrderflowSmcStrategy,
  MultiAgentCouncilStrategy,
  OrderFlowFootprintStrategy,
  AlphaQuantStrategy,
  EmaVwapLiquidityStrategy,
  IfvgInversionStrategy,
  OrderBlockBosStrategy,
  OrbVwapStrategy,
  SmcConfluenceStrategy,
  TurtleDonchianStrategy,
  DualMomentumStrategy,
  ConnorsRsi2Strategy,
  KeltnerSqueezeStrategy,
  DualThrustStrategy,
  QuantEnsembleStrategy,
  AdaptiveRegimeStrategy,
  TrendFollowingStrategy,
  MeanReversionStrategy
};
