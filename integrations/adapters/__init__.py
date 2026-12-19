"""Modular isolation adapters for OpenBB, Qlib, TradingAgents, ai-hedge-fund, and Freqtrade."""

from integrations.adapters.openbb_data import OpenBBDataBridge
from integrations.adapters.qlib_alpha import QlibAlphaEngine, QlibAlphaSignal
from integrations.adapters.tradingagents_bridge import TradingAgentsBridge, ResearchVerdict
from integrations.adapters.hedge_fund_committee import HedgeFundCommittee, CommitteeVerdict
from integrations.adapters.freqtrade_core import FreqtradeExecutionCore, LookaheadAuditResult, SmartExitPlan

__all__ = [
    "OpenBBDataBridge",
    "QlibAlphaEngine",
    "QlibAlphaSignal",
    "TradingAgentsBridge",
    "ResearchVerdict",
    "HedgeFundCommittee",
    "CommitteeVerdict",
    "FreqtradeExecutionCore",
    "LookaheadAuditResult",
    "SmartExitPlan",
]
