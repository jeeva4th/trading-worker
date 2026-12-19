"""Replay & Simulation Verification Script for the Multi-Agent Macro Intelligence Layer.

Feeds realistic breaking economic scenarios through the full multi-agent pipeline:
  1. Surprise Rate Cut (Fed + RBI easing + cooling CPI, plus syndicated duplicate & stale news)
  2. Geopolitical Supply Shock (Strait of Hormuz oil disruption -> indirect macro links to Gold & India)
  3. Earnings Beat (Large-cap bank & tech earnings beat + FII inflow)
  4. Persistent Cross-Cycle Memory resolution & Degraded Fallback validation

Usage:
  .venv\\Scripts\\python.exe -m python.replay_macro_intel
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import shutil
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from python.brain.intelligence_synthesizer import CentralBrainSynthesizer
from python.schemas import MarketIntelligenceReport


def _iso_hours_ago(hours: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat().replace("+00:00", "Z")


def build_scenarios() -> dict[str, dict[str, Any]]:
    now_recent = _iso_hours_ago(0.2)
    stale_time = _iso_hours_ago(120.0)

    return {
        "surprise_rate_cut": {
            "description": "Surprise 50 bps Federal Reserve & RBI rate cut after cooling CPI print (includes duplicate + stale item)",
            "tracked_assets": ["XAU/USD", "BTC/USDT", "NIFTY50", "BANKNIFTY"],
            "current_prices": {"XAU/USD": 2650.0, "BTC/USDT": 94200.0, "NIFTY50": 24450.0, "BANKNIFTY": 52100.0},
            "technical_signals": [
                {"symbol": "XAU/USD", "action": "BUY", "confidence": 72.0, "current_price": 2650.0, "regime": "TRENDING_UP"},
                {"symbol": "BTC/USDT", "action": "BUY", "confidence": 68.0, "current_price": 94200.0, "regime": "BREAKOUT"},
                {"symbol": "NIFTY50", "action": "BUY", "confidence": 64.0, "current_price": 24450.0, "regime": "TRENDING_UP"},
                {"symbol": "BANKNIFTY", "action": "HOLD", "confidence": 52.0, "current_price": 52100.0, "regime": "RANGING"},
            ],
            "injected_articles": [
                {
                    "title": "BREAKING: Federal Reserve delivers surprise 50 bps rate cut as cooling inflation drops below forecast",
                    "summary": "FOMC surprise rate cut injects dollar liquidity and lifts Gold XAU/USD and Bitcoin ETF inflow expectations.",
                    "source": "Federal Reserve",
                    "provider": "replay_fixture",
                    "url": "https://replay.local/fed-cut-1",
                    "published_at_utc": now_recent,
                },
                {
                    # Syndicated near-duplicate to prove semantic deduplication
                    "title": "Federal Reserve delivers surprise 50 bps rate cut as cooling inflation drops below forecast!",
                    "summary": "Syndicated wire copy: FOMC surprise rate cut boosts gold and bitcoin risk appetite.",
                    "source": "Wire Syndication",
                    "provider": "replay_fixture",
                    "url": "https://replay.local/fed-cut-syndicated",
                    "published_at_utc": now_recent,
                },
                {
                    "title": "RBI signals dovish easing pivot supporting Nifty 50 and Bank Nifty banking rally",
                    "summary": "Domestic bond yields fall as RBI liquidity easing buoys Indian banks and FII inflow.",
                    "source": "Reuters",
                    "provider": "replay_fixture",
                    "url": "https://replay.local/rbi-pivot",
                    "published_at_utc": now_recent,
                },
                {
                    # Stale item (>48h) that must be dropped by UTC staleness gate
                    "title": "Old hawkish Fed chatter from five days ago warns of higher for longer rates",
                    "summary": "Stale commentary outside freshness window.",
                    "source": "Archive Wire",
                    "provider": "replay_fixture",
                    "url": "https://replay.local/stale-item",
                    "published_at_utc": stale_time,
                },
            ],
            "injected_calendar": [
                {
                    "event_id": "cal-fomc-cut",
                    "title": "FOMC Emergency Interest Rate Decision",
                    "country": "US",
                    "indicator": "Fed Funds Rate",
                    "impact": "HIGH",
                    "scheduled_utc": now_recent,
                    "actual": "4.25%",
                    "forecast": "4.75%",
                    "previous": "4.75%",
                    "surprise_direction": "DOVISH",
                    "affected_assets": ["XAU/USD", "BTC/USDT", "NIFTY50"],
                }
            ],
        },
        "geopolitical_supply_shock": {
            "description": "Strait of Hormuz tanker escalation sparks crude oil supply shock & global risk-off shift",
            "tracked_assets": ["XAU/USD", "BTC/USDT", "NIFTY50", "BANKNIFTY"],
            "current_prices": {"XAU/USD": 2690.0, "BTC/USDT": 91000.0, "NIFTY50": 24100.0, "BANKNIFTY": 51400.0},
            "technical_signals": [
                {"symbol": "XAU/USD", "action": "BUY", "confidence": 75.0, "current_price": 2690.0, "regime": "BREAKOUT"},
                {"symbol": "BTC/USDT", "action": "BUY", "confidence": 66.0, "current_price": 91000.0, "regime": "MEAN_REVERT"},
                {"symbol": "NIFTY50", "action": "BUY", "confidence": 62.0, "current_price": 24100.0, "regime": "RANGING"},
                {"symbol": "BANKNIFTY", "action": "SELL", "confidence": 65.0, "current_price": 51400.0, "regime": "TRENDING_DOWN"},
            ],
            "injected_articles": [
                {
                    "title": "BREAKING: Strait of Hormuz tanker strike triggers acute crude oil supply shock",
                    "summary": "Brent crude surges 9% amid geopolitical escalation and shipping blockade fears; safe-haven bid lifts Gold while import cost surge weighs on India equities.",
                    "source": "Reuters",
                    "provider": "replay_fixture",
                    "url": "https://replay.local/hormuz-shock",
                    "published_at_utc": now_recent,
                },
                {
                    "title": "Energy spike stokes reaccelerating inflation fears as safe haven demand drives bullion higher",
                    "summary": "Traders rotate into XAU/USD on war escalation while risk assets see FII outflow and leveraged liquidations.",
                    "source": "Bloomberg",
                    "provider": "replay_fixture",
                    "url": "https://replay.local/energy-inflation",
                    "published_at_utc": now_recent,
                },
            ],
            "injected_calendar": [],
        },
        "earnings_beat": {
            "description": "Major Indian banking & IT heavyweight earnings beat with strong guidance & FII inflow",
            "tracked_assets": ["NIFTY50", "BANKNIFTY", "SENSEX", "XAU/USD"],
            "current_prices": {"NIFTY50": 24800.0, "BANKNIFTY": 52950.0, "SENSEX": 81500.0, "XAU/USD": 2645.0},
            "technical_signals": [
                {"symbol": "NIFTY50", "action": "BUY", "confidence": 70.0, "current_price": 24800.0, "regime": "TRENDING_UP"},
                {"symbol": "BANKNIFTY", "action": "BUY", "confidence": 74.0, "current_price": 52950.0, "regime": "BREAKOUT"},
                {"symbol": "SENSEX", "action": "BUY", "confidence": 69.0, "current_price": 81500.0, "regime": "TRENDING_UP"},
                {"symbol": "XAU/USD", "action": "HOLD", "confidence": 50.0, "current_price": 2645.0, "regime": "RANGING"},
            ],
            "injected_articles": [
                {
                    "title": "HDFC Bank and Infosys deliver blockbuster Q3 earnings beat estimates with guidance raised",
                    "summary": "Strong credit growth and FII inflow fuel broad breakout across Bank Nifty, Nifty 50, and Sensex.",
                    "source": "Economic Times",
                    "provider": "replay_fixture",
                    "url": "https://replay.local/india-earnings-beat",
                    "published_at_utc": now_recent,
                }
            ],
            "injected_calendar": [],
        },
    }


async def run_all_scenarios(
    selected_scenario: str | None = None,
    save_artifacts: bool = False,
) -> dict[str, Any]:
    scenarios = build_scenarios()
    if selected_scenario:
        if selected_scenario not in scenarios:
            raise ValueError(f"Unknown scenario '{selected_scenario}'")
        scenarios = {selected_scenario: scenarios[selected_scenario]}

    tmp_dir = PROJECT_ROOT / "data" / f"_replay_tmp_{uuid.uuid4().hex[:8]}"
    try:
        synthesizer = CentralBrainSynthesizer(data_dir=tmp_dir)
        results: dict[str, Any] = {}

        for name, cfg in scenarios.items():
            report: MarketIntelligenceReport = await synthesizer.run_cycle(
                tracked_assets=cfg["tracked_assets"],
                technical_signals=cfg["technical_signals"],
                current_prices=cfg["current_prices"],
                injected_articles=cfg["injected_articles"],
                injected_calendar=cfg["injected_calendar"],
                force_refresh=True,
                disable_llm=True,
                include_live_feeds=False,
                shadow_mode_override=True,
            )
            # Re-validate strict schema roundtrip
            validated = MarketIntelligenceReport.model_validate_json(report.model_dump_json())
            results[name] = {
                "description": cfg["description"],
                "report": validated.model_dump(),
            }

        # Verify cross-cycle memory resolution on next price tick (+2.5% move in Gold & Nifty)
        memory_summary = synthesizer.memory.resolve_with_prices(
            {
                "XAU/USD": 2735.0,
                "BTC/USDT": 96800.0,
                "NIFTY50": 25400.0,
                "BANKNIFTY": 54100.0,
                "SENSEX": 82800.0,
            }
        )

        # Verify graceful degradation fallback on simulated API/LLM failure
        fallback_report = await synthesizer.run_cycle(
            tracked_assets=["XAU/USD", "BTC/USDT"],
            technical_signals=[{"symbol": "XAU/USD", "action": "BUY", "confidence": 70.0, "current_price": 2650.0}],
            current_prices={"XAU/USD": 2650.0, "BTC/USDT": 94000.0},
            force_refresh=True,
            include_live_feeds=False,
            shadow_mode_override=True,
            simulate_failure=True,
        )

        payload = {
            "scenarios": results,
            "memoryVerification": memory_summary.model_dump(),
            "fallbackVerification": {
                "degraded_fallback": fallback_report.degraded_fallback,
                "degraded_reasons": fallback_report.degraded_reasons,
                "fused_action_preserved": fallback_report.fused_signals["XAU/USD"].fused_action,
            },
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    if save_artifacts:
        out_path = PROJECT_ROOT / "data" / "macro_replay_last.json"
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    return payload


def _run_coro_sync(coro: Any) -> Any:
    try:
        coro.send(None)
    except StopIteration as stop:
        return stop.value
    return asyncio.run(coro)


def main() -> None:
    parser = argparse.ArgumentParser(description="Replay economic scenarios through the Macro Intelligence Layer.")
    parser.add_argument("--scenario", default=None, help="Run a single scenario (surprise_rate_cut | geopolitical_supply_shock | earnings_beat)")
    parser.add_argument("--save", action="store_true", help="Write replay output JSON to data/macro_replay_last.json")
    args = parser.parse_args()

    out = _run_coro_sync(run_all_scenarios(selected_scenario=args.scenario, save_artifacts=args.save))
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
