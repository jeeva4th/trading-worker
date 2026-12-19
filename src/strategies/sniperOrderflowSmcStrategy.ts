import { SniperEntryEngine } from '../engine/sniperEntryEngine';
import { Candle, DEFAULT_STRATEGY_SETTINGS, Strategy, StrategySettings, TradeSignal } from '../types';

/**
 * Sniper 4-Stage OrderFlow + SMC Strategy (`sniper_orderflow_smc`).
 * Enforces Regime/Location Gate -> Liquidity Sweep -> Order Flow Confirmation ->
 * MSS Displacement Limit Retest with >= 2.2R net-of-cost expectancy filter.
 */
export class SniperOrderflowSmcStrategy implements Strategy {
  public readonly name = 'Sniper 4-Stage OrderFlow + SMC';
  private settings: StrategySettings;
  private engine: SniperEntryEngine;
  private symbol: string;
  private timeframe: string;

  constructor(settings: Partial<StrategySettings> = {}, symbol = 'BTC/USDT', timeframe = '1h') {
    this.settings = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
    this.engine = new SniperEntryEngine();
    this.symbol = symbol;
    this.timeframe = timeframe;
  }

  analyze(candles: Candle[]): TradeSignal {
    const res = this.engine.evaluate({
      symbol: this.symbol,
      timeframe: this.timeframe,
      candles,
      settings: this.settings,
      minNetRR: Math.max(2.2, this.settings.minRiskRewardRatio ?? 2.2)
    });
    return res.signal;
  }
}
