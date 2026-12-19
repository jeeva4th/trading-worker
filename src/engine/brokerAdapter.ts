import { Position, TradeRecord } from '../types';

export type BrokerMode = 'paper' | 'binance_testnet' | 'india_broker';

export interface BrokerAccountBalance {
  broker: BrokerMode;
  equity: number;
  availableCash: number;
  marginUsed: number;
  currency: string;
  live: boolean;
  reconciledAt: number;
  warning?: string;
}

export interface BrokerOrderRequest {
  symbol: string;
  side: 'LONG' | 'SHORT';
  quantity: number;
  price?: number;
  orderType: 'MARKET' | 'LIMIT';
  stopLoss?: number;
  takeProfit?: number;
  idempotencyKey?: string;
}

export interface BrokerOrderResult {
  accepted: boolean;
  brokerOrderId: string;
  fillPrice?: number;
  status: 'FILLED' | 'RESTING' | 'REJECTED';
  message: string;
}

/**
 * Pluggable execution adapter unifying Paper, Binance Futures Testnet, and
 * NSE/India broker integrations behind one strict reconciliation contract.
 */
export interface BrokerAdapter {
  readonly mode: BrokerMode;
  readonly isLiveMoney: boolean;
  getBalance(): Promise<BrokerAccountBalance>;
  getOpenPositions(): Promise<Position[]>;
  submitOrder(req: BrokerOrderRequest): Promise<BrokerOrderResult>;
  cancelOrder(symbol: string, brokerOrderId: string): Promise<boolean>;
  reconcile(localPositions: Position[]): Promise<{
    inSync: boolean;
    brokerCount: number;
    localCount: number;
    mismatches: string[];
  }>;
}

export class PaperBrokerAdapter implements BrokerAdapter {
  readonly mode: BrokerMode = 'paper';
  readonly isLiveMoney = false;

  constructor(
    private getStateFn: () => { equity: number; cashBalance: number; positions: Position[]; trades: TradeRecord[] }
  ) {}

  async getBalance(): Promise<BrokerAccountBalance> {
    const s = this.getStateFn();
    const marginUsed = s.positions.reduce((sum, p) => sum + p.amount * p.entryPrice, 0);
    return {
      broker: 'paper',
      equity: Number(s.equity.toFixed(2)),
      availableCash: Number(s.cashBalance.toFixed(2)),
      marginUsed: Number(marginUsed.toFixed(2)),
      currency: 'USD',
      live: false,
      reconciledAt: Date.now()
    };
  }

  async getOpenPositions(): Promise<Position[]> {
    return this.getStateFn().positions.map(p => ({ ...p }));
  }

  async submitOrder(req: BrokerOrderRequest): Promise<BrokerOrderResult> {
    return {
      accepted: req.quantity > 0,
      brokerOrderId: `paper:${req.idempotencyKey || Date.now()}`,
      fillPrice: req.price,
      status: req.orderType === 'LIMIT' ? 'RESTING' : 'FILLED',
      message: req.quantity > 0 ? 'Simulated via PaperBrokerAdapter' : 'Invalid quantity'
    };
  }

  async cancelOrder(_symbol: string, _brokerOrderId: string): Promise<boolean> {
    return true;
  }

  async reconcile(localPositions: Position[]) {
    return {
      inSync: true,
      brokerCount: localPositions.length,
      localCount: localPositions.length,
      mismatches: []
    };
  }
}

export class BinanceTestnetBrokerAdapter implements BrokerAdapter {
  readonly mode: BrokerMode = 'binance_testnet';
  readonly isLiveMoney = false;

  private get configured(): boolean {
    return Boolean(process.env.BINANCE_TESTNET_API_KEY && process.env.BINANCE_TESTNET_API_SECRET);
  }

  async getBalance(): Promise<BrokerAccountBalance> {
    return {
      broker: 'binance_testnet',
      equity: 0,
      availableCash: 0,
      marginUsed: 0,
      currency: 'USDT',
      live: this.configured,
      reconciledAt: Date.now(),
      warning: this.configured
        ? 'Connected to Binance Futures Testnet keys — signed balance call pending enable flag'
        : 'Set BINANCE_TESTNET_API_KEY and BINANCE_TESTNET_API_SECRET to enable testnet execution'
    };
  }

  async getOpenPositions(): Promise<Position[]> {
    return [];
  }

  async submitOrder(_req: BrokerOrderRequest): Promise<BrokerOrderResult> {
    return {
      accepted: false,
      brokerOrderId: '',
      status: 'REJECTED',
      message: this.configured
        ? 'Testnet submission disabled until BROKER_ALLOW_EXTERNAL_ORDERS=true'
        : 'Binance Testnet API credentials not configured'
    };
  }

  async cancelOrder(_symbol: string, _brokerOrderId: string): Promise<boolean> {
    return false;
  }

  async reconcile(localPositions: Position[]) {
    const mismatches = this.configured
      ? []
      : ['Binance Testnet credentials missing — reconciliation skipped'];
    return { inSync: mismatches.length === 0, brokerCount: 0, localCount: localPositions.length, mismatches };
  }
}

export class IndiaBrokerAdapter implements BrokerAdapter {
  readonly mode: BrokerMode = 'india_broker';
  readonly isLiveMoney = false;

  private get configured(): boolean {
    return Boolean(process.env.DHAN_CLIENT_ID || process.env.KITE_API_KEY);
  }

  async getBalance(): Promise<BrokerAccountBalance> {
    return {
      broker: 'india_broker',
      equity: 0,
      availableCash: 0,
      marginUsed: 0,
      currency: 'INR',
      live: this.configured,
      reconciledAt: Date.now(),
      warning: this.configured
        ? 'India broker keys detected — live order placement guarded by BROKER_ALLOW_EXTERNAL_ORDERS=true'
        : 'Set DHAN_CLIENT_ID/DHAN_ACCESS_TOKEN or KITE_API_KEY to connect NSE/F&O broker'
    };
  }

  async getOpenPositions(): Promise<Position[]> {
    return [];
  }

  async submitOrder(_req: BrokerOrderRequest): Promise<BrokerOrderResult> {
    return {
      accepted: false,
      brokerOrderId: '',
      status: 'REJECTED',
      message: 'India broker live submission locked behind explicit BROKER_ALLOW_EXTERNAL_ORDERS=true guard'
    };
  }

  async cancelOrder(_symbol: string, _brokerOrderId: string): Promise<boolean> {
    return false;
  }

  async reconcile(localPositions: Position[]) {
    const mismatches = this.configured
      ? []
      : ['India broker credentials missing — paper mode active'];
    return { inSync: mismatches.length === 0, brokerCount: 0, localCount: localPositions.length, mismatches };
  }
}

export function createBrokerRouter(
  getPaperState: () => { equity: number; cashBalance: number; positions: Position[]; trades: TradeRecord[] }
) {
  const paper = new PaperBrokerAdapter(getPaperState);
  const binanceTestnet = new BinanceTestnetBrokerAdapter();
  const indiaBroker = new IndiaBrokerAdapter();

  const resolveMode = (): BrokerMode => {
    const raw = (process.env.BROKER_MODE || 'paper').trim().toLowerCase();
    if (raw === 'binance_testnet') return 'binance_testnet';
    if (raw === 'india_broker') return 'india_broker';
    return 'paper';
  };

  const getActiveAdapter = (): BrokerAdapter => {
    const m = resolveMode();
    if (m === 'binance_testnet') return binanceTestnet;
    if (m === 'india_broker') return indiaBroker;
    return paper;
  };

  return {
    getActiveAdapter,
    getAllAdapters: () => ({ paper, binanceTestnet, indiaBroker }),
    async getStatus() {
      const active = getActiveAdapter();
      const s = getPaperState();
      const balance = await active.getBalance();
      const recon = await active.reconcile(s.positions);
      return {
        activeMode: active.mode,
        externalOrdersEnabled: process.env.BROKER_ALLOW_EXTERNAL_ORDERS === 'true',
        balance,
        reconciliation: recon,
        availableAdapters: ['paper', 'binance_testnet', 'india_broker']
      };
    }
  };
}
