import { ExecutionCostModel } from '../engine/costModel';
import { AggregatedMarketSummary, DexPoolAggregator } from './poolAggregator';
import { isValidSolanaAddress, SolanaOnChainScanner, SolanaOnChainSnapshot } from './solanaScanner';

export type RiskVerdict = 'SAFE' | 'CAUTION' | 'HIGH_RISK' | 'CRITICAL';
export type VerdictBand = 'CLEAN' | 'OK' | 'RISKY' | 'DANGER';

export interface RiskCheckItem {
  key: string;
  name: string;
  status: 'PASS' | 'WARN' | 'FAIL' | 'UNKNOWN';
  detail: string;
}

export interface TokenRiskReport {
  mint: string;
  symbol: string;
  name: string;
  score: number; // 0 (critical risk) to 100 (cleanest)
  verdict: RiskVerdict;
  verdictBand: VerdictBand;
  partial: boolean;
  tradeAllowed: boolean;
  guardReason: string | null;
  redFlags: string[];
  caps: string[];
  warnings: string[];
  checks: RiskCheckItem[];
  partScores: {
    contractSafety: number;    // /35
    liquidityDepth: number;    // /25
    holderDistribution: number;// /25
    sellImpactSafety: number;  // /15
  };
  sellImpactEstimate: {
    topHolderDropPct: number;
    top5DropPct: number;
    reserveTokensEstimate: number | null;
    scenarioSummary: string;
  };
  market: AggregatedMarketSummary;
  onChain: SolanaOnChainSnapshot;
  analyzedAt: number;
}

export interface RiskGuardConfig {
  minSafeScore: number;
  minLiquidityUsd: number;
  maxTopHolderShare: number;
  blockActiveMintAuthority: boolean;
  blockActiveFreezeAuthority: boolean;
}

export const DEFAULT_RISK_GUARD: RiskGuardConfig = {
  minSafeScore: 55,
  minLiquidityUsd: 10000,
  maxTopHolderShare: 0.25,
  blockActiveMintAuthority: true,
  blockActiveFreezeAuthority: true
};

/**
 * Evaluates token safety, liquidity depth, contract authorities, and AMM sell impact
 * to protect automated trading and manual entries from rugs or illiquid traps.
 */
export class DexRiskScorer {
  private poolAggregator = new DexPoolAggregator();
  private solanaScanner = new SolanaOnChainScanner();

  async analyzeToken(mint: string, guardCfg: Partial<RiskGuardConfig> = {}): Promise<TokenRiskReport> {
    const cfg = { ...DEFAULT_RISK_GUARD, ...guardCfg };
    const cleanMint = mint.trim();

    // First pass: fetch on-chain state & DEX pools in parallel
    const [onChainInitial, marketInitial] = await Promise.all([
      this.solanaScanner.inspectMint(cleanMint),
      this.poolAggregator.fetchTokenMarket(cleanMint)
    ]);

    // Recompute market caps accurately using fixedSupply = !mintAuthority
    const fixedSupply = Boolean(onChainInitial.mintInfo && !onChainInitial.mintInfo.mintAuthority);
    const market = await this.poolAggregator.fetchTokenMarket(cleanMint, {
      supply: onChainInitial.mintInfo?.supply ?? null,
      fixedSupply
    }).catch(() => marketInitial);

    // Filter out any known pool addresses from holder concentration if found
    const knownPools = market.pools.map(p => p.poolAddress);
    const onChain = knownPools.length > 0 && onChainInitial.rpcAvailable
      ? {
          ...onChainInitial,
          topHolders: onChainInitial.topHolders.map(h => {
            if (!h.isInfraPool && (knownPools.includes(h.tokenAccount) || (h.owner && knownPools.includes(h.owner)))) {
              return { ...h, isInfraPool: true, infraLabel: 'DEX Pool Vault' };
            }
            return h;
          })
        }
      : onChainInitial;

    const checks: RiskCheckItem[] = [];
    const redFlags: string[] = [];
    const caps: string[] = [];
    const warnings: string[] = [];

    let contractSafety = 35;
    let liquidityDepth = 25;
    let holderDistribution = 25;
    let sellImpactSafety = 15;
    let partial = false;

    // 1. Contract Authority Checks (35 pts)
    const mi = onChain.mintInfo;
    if (mi) {
      if (mi.mintAuthority) {
        contractSafety -= 20;
        const msg = `Active Mint Authority (${mi.mintAuthority.slice(0, 6)}...) can dilute supply`;
        redFlags.push(msg);
        checks.push({ key: 'mint_auth', name: 'Mint Authority', status: 'FAIL', detail: msg });
      } else {
        checks.push({ key: 'mint_auth', name: 'Mint Authority', status: 'PASS', detail: 'Revoked (fixed supply)' });
      }

      if (mi.freezeAuthority) {
        contractSafety -= 15;
        const msg = `Active Freeze Authority (${mi.freezeAuthority.slice(0, 6)}...) can lock wallets`;
        redFlags.push(msg);
        checks.push({ key: 'freeze_auth', name: 'Freeze Authority', status: 'FAIL', detail: msg });
      } else {
        checks.push({ key: 'freeze_auth', name: 'Freeze Authority', status: 'PASS', detail: 'Revoked' });
      }

      if (mi.transferFeeBps !== null && mi.transferFeeBps > 0) {
        const feePct = mi.transferFeeBps / 100;
        if (feePct >= 5) {
          contractSafety -= 15;
          redFlags.push(`High Token-2022 transfer tax: ${feePct.toFixed(2)}%`);
          checks.push({ key: 'transfer_fee', name: 'Transfer Fee', status: 'FAIL', detail: `${feePct.toFixed(2)}% fee on transfers` });
        } else {
          contractSafety -= 6;
          warnings.push(`Token-2022 transfer fee active: ${feePct.toFixed(2)}%`);
          checks.push({ key: 'transfer_fee', name: 'Transfer Fee', status: 'WARN', detail: `${feePct.toFixed(2)}% fee` });
        }
      } else {
        checks.push({ key: 'transfer_fee', name: 'Transfer Fee', status: 'PASS', detail: '0% (Standard SPL / no fee)' });
      }
    } else {
      partial = true;
      contractSafety = 15;
      const errDetail = onChain.rpcError || 'On-chain mint metadata unread (never silent-passed)';
      caps.push(`PARTIAL · ${errDetail}`);
      warnings.push(errDetail);
      checks.push({ key: 'mint_auth', name: 'Contract Authorities', status: 'UNKNOWN', detail: errDetail });
    }
    contractSafety = Math.max(0, contractSafety);

    // 2. Liquidity Depth Check (25 pts)
    const primaryLiq = market.primaryPool?.liquidityUsd ?? market.liquidityTotalUsd ?? null;
    if (primaryLiq === null) {
      partial = true;
      liquidityDepth = 10;
      caps.push('Pool liquidity unknown across DEX aggregators (shown as N/A, never $0)');
      warnings.push('Liquidity unknown across DEX aggregators');
      checks.push({ key: 'liquidity', name: 'Pool Liquidity', status: 'UNKNOWN', detail: 'N/A — no priced pool liquidity found' });
    } else if (primaryLiq < 1000) {
      liquidityDepth = 0;
      const msg = `Critically thin liquidity ($${primaryLiq.toFixed(0)} < $1,000)`;
      redFlags.push(msg);
      checks.push({ key: 'liquidity', name: 'Pool Liquidity', status: 'FAIL', detail: msg });
    } else if (primaryLiq < cfg.minLiquidityUsd) {
      liquidityDepth = 10;
      const msg = `Low liquidity ($${primaryLiq.toLocaleString(undefined, { maximumFractionDigits: 0 })} < $${cfg.minLiquidityUsd.toLocaleString()} threshold)`;
      caps.push(msg);
      warnings.push(msg);
      checks.push({ key: 'liquidity', name: 'Pool Liquidity', status: 'WARN', detail: msg });
    } else {
      liquidityDepth = primaryLiq >= 100000 ? 25 : primaryLiq >= 25000 ? 21 : 17;
      checks.push({
        key: 'liquidity',
        name: 'Pool Liquidity',
        status: 'PASS',
        detail: `$${primaryLiq.toLocaleString(undefined, { maximumFractionDigits: 0 })} across ${market.liquidityPoolCount} pool(s)`
      });
    }

    // 3. Holder Concentration & AMM Sell Impact Simulation (25 + 15 pts)
    const nonPoolHolders = onChain.topHolders.filter(h => !h.isInfraPool);
    const top1Share = nonPoolHolders[0]?.shareOfSupply || 0;
    const top5Share = nonPoolHolders.slice(0, 5).reduce((s, h) => s + h.shareOfSupply, 0);
    const top10Share = nonPoolHolders.slice(0, 10).reduce((s, h) => s + h.shareOfSupply, 0);

    let reserveTokensEstimate: number | null = null;
    if (market.primaryPool?.liquidityBase && market.primaryPool.liquidityBase > 0) {
      reserveTokensEstimate = market.primaryPool.liquidityBase;
    } else if (primaryLiq && market.priceUsd && market.priceUsd > 0) {
      reserveTokensEstimate = (primaryLiq * 0.5) / market.priceUsd;
    }

    const supply = mi?.supply || 0;
    const top1Drop = reserveTokensEstimate && supply > 0
      ? ExecutionCostModel.constantProductSellImpact(top1Share * supply, reserveTokensEstimate)
      : 0;
    const top5Drop = reserveTokensEstimate && supply > 0
      ? ExecutionCostModel.constantProductSellImpact(top5Share * supply, reserveTokensEstimate)
      : 0;

    if (onChain.rpcAvailable && nonPoolHolders.length > 0) {
      if (top1Drop >= 0.5) {
        holderDistribution = 0;
        sellImpactSafety = 0;
        const msg = `Top non-pool holder (${(top1Share * 100).toFixed(1)}%) could drop price -${(top1Drop * 100).toFixed(0)}% if sold`;
        redFlags.push(msg);
        checks.push({ key: 'concentration', name: 'Holder Concentration', status: 'FAIL', detail: msg });
      } else if (top1Share >= cfg.maxTopHolderShare) {
        holderDistribution = 5;
        sellImpactSafety = top1Drop >= 0.35 ? 4 : 9;
        const msg = `Top non-pool wallet holds ${(top1Share * 100).toFixed(1)}% (est. -${(top1Drop * 100).toFixed(0)}% AMM impact)`;
        redFlags.push(msg);
        checks.push({ key: 'concentration', name: 'Holder Concentration', status: 'FAIL', detail: msg });
      } else if (top10Share >= 0.55) {
        holderDistribution = 12;
        sellImpactSafety = Math.max(3, Math.round(15 * (1 - Math.min(1, top5Drop / 0.6))));
        const msg = `Top 10 non-pool holders control ${(top10Share * 100).toFixed(1)}% of supply`;
        caps.push(msg);
        warnings.push(msg);
        checks.push({ key: 'concentration', name: 'Holder Concentration', status: 'WARN', detail: msg });
      } else {
        holderDistribution = Math.max(8, Math.round(25 * (1 - Math.min(1, top10Share / 0.7))));
        sellImpactSafety = Math.max(4, Math.round(15 * (1 - Math.min(1, top1Drop / 0.5))));
        checks.push({
          key: 'concentration',
          name: 'Holder Concentration',
          status: 'PASS',
          detail: `Top 1: ${(top1Share * 100).toFixed(1)}% | Top 10: ${(top10Share * 100).toFixed(1)}%`
        });
      }
    } else {
      partial = true;
      holderDistribution = 10;
      sellImpactSafety = 8;
      caps.push('PARTIAL · Top holder distribution unread');
      checks.push({ key: 'concentration', name: 'Holder Concentration', status: 'UNKNOWN', detail: 'Holder distribution not read' });
    }

    // 4. Microstructure & Order Flow
    const buyPct = market.buyPressure5mPct;
    if (buyPct !== null) {
      const m5 = market.primaryPool?.m5;
      if (buyPct < 30 && (m5?.txs || 0) >= 10) {
        sellImpactSafety = Math.max(0, sellImpactSafety - 4);
        warnings.push(`Heavy 5m sell pressure (${buyPct}% buys vs ${(100 - buyPct).toFixed(1)}% sells)`);
      }
      checks.push({
        key: 'flow',
        name: '5m Order Flow',
        status: buyPct >= 45 ? 'PASS' : 'WARN',
        detail: `${m5?.buys ?? 0} buys / ${m5?.sells ?? 0} sells (${buyPct}% buy ratio)`
      });
    }

    let score = Math.max(0, Math.min(100, Math.round(contractSafety + liquidityDepth + holderDistribution + sellImpactSafety)));
    if (redFlags.length >= 2) score = Math.min(score, 39);
    else if (redFlags.length === 1) score = Math.min(score, 54);
    else if (caps.length > 0) score = Math.min(score, 59);

    const verdictBand: VerdictBand =
      redFlags.length > 0 || score < 40
        ? 'DANGER'
        : caps.length > 0 || score < 60
          ? 'RISKY'
          : score >= 80
            ? 'CLEAN'
            : 'OK';

    const verdict: RiskVerdict =
      verdictBand === 'CLEAN'
        ? 'SAFE'
        : verdictBand === 'OK'
          ? 'CAUTION'
          : verdictBand === 'RISKY'
            ? 'HIGH_RISK'
            : 'CRITICAL';

    const blockedByAuthority =
      (cfg.blockActiveMintAuthority && Boolean(mi?.mintAuthority)) ||
      (cfg.blockActiveFreezeAuthority && Boolean(mi?.freezeAuthority));

    const tradeAllowed =
      score >= cfg.minSafeScore &&
      redFlags.length === 0 &&
      !blockedByAuthority &&
      (primaryLiq === null || primaryLiq >= cfg.minLiquidityUsd);

    const guardReason = tradeAllowed
      ? null
      : redFlags[0] || caps[0] || warnings[0] || `Risk score ${score}/100 below safe minimum (${cfg.minSafeScore})`;

    const scenarioSummary = reserveTokensEstimate && supply > 0
      ? `If top 5 non-pool wallets (${(top5Share * 100).toFixed(1)}% supply) sold into current pool reserves, simulated price impact is -${(top5Drop * 100).toFixed(1)}%.`
      : 'Sell scenario unavailable (pool token reserve or supply unknown).';

    return {
      mint: cleanMint,
      symbol: market.primaryPool?.baseSymbol || mi?.symbol || cleanMint.slice(0, 6),
      name: market.primaryPool?.baseName || mi?.name || 'Solana Token',
      score,
      verdict,
      verdictBand,
      partial,
      tradeAllowed,
      guardReason,
      redFlags,
      caps,
      warnings,
      checks,
      partScores: {
        contractSafety,
        liquidityDepth,
        holderDistribution,
        sellImpactSafety
      },
      sellImpactEstimate: {
        topHolderDropPct: Number((top1Drop * 100).toFixed(1)),
        top5DropPct: Number((top5Drop * 100).toFixed(1)),
        reserveTokensEstimate,
        scenarioSummary
      },
      market,
      onChain,
      analyzedAt: Date.now()
    };
  }

  /**
   * Quick check used by PaperTrader before opening trades on Solana mints or DEX pairs.
   */
  async evaluateTradeGuard(symbolOrMint: string): Promise<{ allowed: boolean; report?: TokenRiskReport; reason?: string }> {
    const token = symbolOrMint.trim();
    if (!isValidSolanaAddress(token)) {
      // Standard CEX pair (e.g. BTC/USDT, XAU/USD): passes on-chain DEX rug check
      return { allowed: true };
    }
    const report = await this.analyzeToken(token);
    return {
      allowed: report.tradeAllowed,
      report,
      reason: report.guardReason || undefined
    };
  }
}
