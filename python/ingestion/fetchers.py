"""Asynchronous News & Macroeconomic Data Ingestion Pipeline.

Supports pluggable providers:
  - Free RSS macro/financial feeds (Reuters/Bloomberg/CNBC search, Yahoo Finance, FXStreet, ET/Moneycontrol)
  - GDELT 2.0 Doc API (zero-key global geopolitical & macro stream)
  - NewsAPI (`NEWSAPI_KEY`)
  - Alpha Vantage Market News & Sentiment (`ALPHAVANTAGE_API_KEY`)
  - Finnhub General News & Economic Calendar (`FINNHUB_API_KEY`)

Applies semantic/hash deduplication, strict UTC timestamp & staleness filtering,
exponential recency decay weighting, and direct + indirect macro asset correlation mapping.
"""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor, as_completed
import email.utils
import hashlib
import math
import os
import re
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from typing import Any

import requests

from python.schemas import EconomicCalendarEvent, IngestionBatch, IngestionStats, NewsArticle


DEFAULT_TRACKED_ASSETS = [
    "XAU/USD",
    "BTC/USDT",
    "ETH/USDT",
    "SOL/USDT",
    "BNB/USDT",
    "NIFTY50",
    "BANKNIFTY",
    "SENSEX",
]

SOURCE_CREDIBILITY: dict[str, float] = {
    "federal reserve": 0.98,
    "fomc": 0.98,
    "rbi": 0.98,
    "ecb": 0.96,
    "reuters": 0.95,
    "bloomberg": 0.95,
    "financial times": 0.92,
    "wsj": 0.92,
    "cnbc": 0.88,
    "finnhub": 0.86,
    "alphavantage": 0.85,
    "economic times": 0.84,
    "yahoo": 0.82,
    "fxstreet": 0.82,
    "coindesk": 0.82,
    "gdelt": 0.76,
}

RSS_FEEDS: list[tuple[str, str]] = [
    (
        "Global Macro RSS",
        "https://news.google.com/rss/search?q=(Federal+Reserve+OR+FOMC+OR+CPI+OR+inflation+OR+GDP+OR+gold+OR+bitcoin)&hl=en-US&gl=US&ceid=US:en",
    ),
    (
        "Yahoo Finance Macro",
        "https://feeds.finance.yahoo.com/rss/2.0/headline?s=%5EGSPC,%5ENSEI,GC=F,BTC-USD&region=US&lang=en-US",
    ),
    (
        "FXStreet News",
        "https://www.fxstreet.com/rss/news",
    ),
    (
        "India Macro & RBI",
        "https://news.google.com/rss/search?q=(RBI+OR+Nifty+50+OR+Sensex+OR+India+GDP+OR+rupee)&hl=en-IN&gl=IN&ceid=IN:en",
    ),
]

HIGH_IMPACT_KEYWORDS = re.compile(
    r"\b(fomc|fed|rate cut|rate hike|emergency|cpi|inflation|nfp|payroll|gdp|recession|default|bank run|war|missile|sanction|tariff|opec|supply shock|sec|etf|rbi|mpc)\b",
    re.IGNORECASE,
)

BULLISH_TERMS = re.compile(
    r"\b(rate cut|dovish|easing|stimulus|cools|cooling|disinflation|beats|beat|surge|rally|approval|etf inflow|ceasefire|liquidity injection|growth accelerates|upgrade)\b",
    re.IGNORECASE,
)
BEARISH_TERMS = re.compile(
    r"\b(rate hike|hawkish|tightening|hotter|hot cpi|sticky inflation|recession|default|crash|selloff|sell-off|war|escalation|missile|sanction|tariff|outflow|miss|downgrade|contraction)\b",
    re.IGNORECASE,
)


def _parse_utc_timestamp(raw: str | int | float | None, fallback_ts: float | None = None) -> float:
    """Parse ISO8601, RFC2822, AlphaVantage compact, or epoch timestamps to UTC seconds."""
    now = fallback_ts if fallback_ts is not None else time.time()
    if raw is None or raw == "":
        return now
    if isinstance(raw, (int, float)):
        val = float(raw)
        return val / 1000.0 if val > 1e12 else val

    text = str(raw).strip()
    if re.fullmatch(r"\d{10,13}", text):
        val = float(text)
        return val / 1000.0 if val > 1e12 else val

    # Alpha Vantage format: 20261214T183000
    m_av = re.fullmatch(r"(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})", text)
    if m_av:
        dt = datetime(
            int(m_av.group(1)),
            int(m_av.group(2)),
            int(m_av.group(3)),
            int(m_av.group(4)),
            int(m_av.group(5)),
            int(m_av.group(6)),
            tzinfo=timezone.utc,
        )
        return dt.timestamp()

    # ISO-8601
    try:
        iso_norm = text.replace("Z", "+00:00")
        dt = datetime.fromisoformat(iso_norm)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).timestamp()
    except ValueError:
        pass

    # RFC-2822 (RSS pubDate)
    try:
        dt = email.utils.parsedate_to_datetime(text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).timestamp()
    except Exception:
        return now


def _credibility_for(source: str) -> float:
    low = (source or "").lower()
    for key, score in SOURCE_CREDIBILITY.items():
        if key in low:
            return score
    return 0.70


def _tokenize_title(title: str) -> set[str]:
    stop = {"the", "a", "an", "to", "of", "in", "on", "for", "and", "or", "with", "as", "at", "by", "from", "is", "are"}
    tokens = set(re.findall(r"[a-z0-9]{2,}", (title or "").lower()))
    return tokens - stop


def _is_near_duplicate(title_a: str, seen_hashes: set[str], seen_tokens: list[set[str]]) -> bool:
    norm = re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", title_a.lower())).strip()
    digest = hashlib.sha1(norm[:90].encode("utf-8")).hexdigest()
    if digest in seen_hashes:
        return True
    toks = _tokenize_title(title_a)
    if len(toks) >= 3:
        for prev in seen_tokens:
            inter = len(toks & prev)
            union = len(toks | prev)
            if union > 0 and (inter / union) >= 0.65:
                return True
    seen_hashes.add(digest)
    if toks:
        seen_tokens.append(toks)
    return False


def map_asset_correlations(
    title: str,
    summary: str,
    tracked_assets: list[str] | None = None,
) -> tuple[list[str], list[str], str, float]:
    """Map headlines & entities directly and via indirect macro correlations.

    Returns (matched_assets, indirect_macro_links, event_category, sentiment_hint).
    """
    assets = tracked_assets or DEFAULT_TRACKED_ASSETS
    text = f"{title} {summary}".lower()
    matched: set[str] = set()
    indirect: list[str] = []

    # Direct symbol / asset class hits
    if re.search(r"\b(gold|xau|bullion|precious metal)\b", text):
        for a in assets:
            if "XAU" in a.upper() or "GOLD" in a.upper():
                matched.add(a)
    if re.search(r"\b(bitcoin|btc|crypto|ethereum|eth|solana|sol|bnb|altcoin|defi|stablecoin)\b", text):
        for a in assets:
            if any(c in a.upper() for c in ("BTC", "ETH", "SOL", "BNB", "XRP")):
                matched.add(a)
        if re.search(r"\bbitcoin|btc\b", text):
            for a in assets:
                if "BTC" in a.upper():
                    matched.add(a)
    if re.search(r"\b(nifty|banknifty|sensex|rbi|sebi|rupee|inr|india|nse|bse|fii|dii)\b", text):
        for a in assets:
            if any(ind in a.upper() for ind in ("NIFTY", "SENSEX", "BANKNIFTY", "FINNIFTY", ".NS", ".BO")):
                matched.add(a)
    if re.search(r"\b(apple|aapl|nvidia|nvda|microsoft|msft|nasdaq|s&p|tech)\b", text):
        for a in assets:
            if any(eq in a.upper() for eq in ("AAPL", "NVDA", "MSFT", "NDX", "SPX")):
                matched.add(a)

    # Indirect macro correlation graph
    category = "GENERAL_MACRO"
    if re.search(r"\b(fomc|fed|rate cut|rate hike|interest rate|powell|central bank|rbi|mpc|ecb|yield|treasury|dxy|dollar)\b", text):
        category = "CENTRAL_BANK_RATES"
        indirect.append("Rates/Liquidity -> Gold, Crypto & Equities sensitivity")
        for a in assets:
            if any(k in a.upper() for k in ("XAU", "BTC", "ETH", "SOL", "NIFTY", "BANKNIFTY", "SENSEX")):
                matched.add(a)
    if re.search(r"\b(cpi|inflation|pce|ppi|deflation)\b", text):
        category = "INFLATION_RELEASE"
        indirect.append("Inflation -> Real Yields -> Gold & Risk Assets")
        for a in assets:
            if any(k in a.upper() for k in ("XAU", "BTC", "ETH", "NIFTY", "SENSEX")):
                matched.add(a)
    if re.search(r"\b(oil|crude|brent|wti|opec|hormuz|energy shock|supply shock)\b", text):
        category = "COMMODITY_SUPPLY_SHOCK"
        indirect.append("Oil/Supply Shock -> Inflation/Energy Up, Airlines/India Import Margin Down, Gold Safe-Haven Bid")
        for a in assets:
            if any(k in a.upper() for k in ("XAU", "BTC", "NIFTY", "SENSEX")):
                matched.add(a)
    if re.search(r"\b(war|missile|conflict|sanction|tariff|geopolit|election|escalation|ceasefire)\b", text):
        category = "GEOPOLITICS_TRADE"
        indirect.append("Geopolitical Shock -> Safe-Haven Gold Bid vs Risk-Asset Volatility")
        for a in assets:
            if any(k in a.upper() for k in ("XAU", "BTC", "ETH", "NIFTY", "SENSEX")):
                matched.add(a)
    if re.search(r"\b(gdp|payroll|nfp|unemployment|jobless|pmi|recession|earnings|guidance)\b", text):
        category = "GROWTH_JOBS_EARNINGS"
        indirect.append("Growth/Jobs -> Risk Appetite & Equities/Crypto Beta")
        for a in assets:
            matched.add(a)

    if not matched:
        matched.update(assets[:4])

    bull_hits = len(BULLISH_TERMS.findall(text))
    bear_hits = len(BEARISH_TERMS.findall(text))
    raw_sent = 0.0
    if bull_hits or bear_hits:
        raw_sent = (bull_hits - bear_hits) / max(1, bull_hits + bear_hits)

    return sorted(matched), indirect, category, max(-1.0, min(1.0, raw_sent))


def preprocess_articles(
    raw_items: list[dict[str, Any]],
    tracked_assets: list[str] | None = None,
    now_ts: float | None = None,
    max_age_hours: float = 48.0,
    half_life_hours: float = 8.0,
) -> tuple[list[NewsArticle], IngestionStats]:
    """Deduplicate, enforce UTC staleness filtering, compute recency decay, and map assets."""
    ref_now = now_ts if now_ts is not None else time.time()
    seen_hashes: set[str] = set()
    seen_tokens: list[set[str]] = []

    kept: list[NewsArticle] = []
    dedup_filtered = 0
    stale_filtered = 0
    providers: set[str] = set()

    # Sort newest first so freshest wire source wins deduplication
    ordered = sorted(
        raw_items,
        key=lambda x: _parse_utc_timestamp(
            x.get("published_at_utc") or x.get("published_at") or x.get("pubDate") or x.get("timestamp"),
            ref_now,
        ),
        reverse=True,
    )

    for idx, item in enumerate(ordered):
        title = str(item.get("title") or "").strip()
        if not title:
            continue
        provider = str(item.get("provider") or "rss")
        providers.add(provider)
        pub_ts = _parse_utc_timestamp(
            item.get("published_at_utc") or item.get("published_at") or item.get("pubDate") or item.get("timestamp"),
            ref_now,
        )
        age_hours = max(0.0, (ref_now - pub_ts) / 3600.0)

        if age_hours > max_age_hours:
            stale_filtered += 1
            continue

        if _is_near_duplicate(title, seen_hashes, seen_tokens):
            dedup_filtered += 1
            continue

        summary = str(item.get("summary") or item.get("description") or "").strip()
        source = str(item.get("source") or provider).strip()
        url = str(item.get("url") or item.get("link") or "").strip()

        recency_weight = round(math.exp(-math.log(2.0) * (age_hours / max(0.5, half_life_hours))), 4)
        credibility = _credibility_for(source)
        matched_assets, indirect_links, category, sent_hint = map_asset_correlations(title, summary, tracked_assets)
        if item.get("sentiment_hint") is not None:
            try:
                sent_hint = max(-1.0, min(1.0, float(item["sentiment_hint"])))
            except (TypeError, ValueError):
                pass

        is_breaking = bool(HIGH_IMPACT_KEYWORDS.search(f"{title} {summary}")) and age_hours <= 6.0
        pub_iso = datetime.fromtimestamp(pub_ts, tz=timezone.utc).isoformat().replace("+00:00", "Z")
        aid = hashlib.sha1(f"{source}:{title}:{int(pub_ts)}:{idx}".encode("utf-8")).hexdigest()[:14]

        kept.append(
            NewsArticle(
                article_id=aid,
                title=title,
                summary=summary[:500],
                source=source,
                provider=provider,
                url=url,
                published_at_utc=pub_iso,
                published_ts=pub_ts,
                age_hours=round(age_hours, 2),
                recency_weight=recency_weight,
                credibility_score=credibility,
                is_breaking_high_impact=is_breaking,
                event_category=category,
                matched_assets=matched_assets,
                indirect_macro_links=indirect_links,
                sentiment_hint=round(sent_hint, 3),
            )
        )

    stats = IngestionStats(
        raw_articles_count=len(raw_items),
        deduplicated_count=dedup_filtered,
        stale_filtered_count=stale_filtered,
        kept_articles_count=len(kept),
        high_impact_breaking_count=sum(1 for a in kept if a.is_breaking_high_impact),
        active_providers=sorted(providers),
    )
    return kept, stats


class NewsEconomicIngestionPipeline:
    """Asynchronous fetcher & normalizer for global news and macroeconomic releases."""

    def __init__(
        self,
        tracked_assets: list[str] | None = None,
        max_age_hours: float = 48.0,
        half_life_hours: float = 8.0,
        timeout_sec: float = 6.0,
    ) -> None:
        self.tracked_assets = tracked_assets or list(DEFAULT_TRACKED_ASSETS)
        self.max_age_hours = max_age_hours
        self.half_life_hours = half_life_hours
        self.timeout_sec = timeout_sec

    def _http_get_json(self, url: str, params: dict[str, Any] | None = None) -> Any:
        resp = requests.get(url, params=params, timeout=self.timeout_sec, headers={"User-Agent": "AetherQuant/2.0"})
        resp.raise_for_status()
        return resp.json()

    def _http_get_text(self, url: str) -> str:
        resp = requests.get(url, timeout=self.timeout_sec, headers={"User-Agent": "AetherQuant/2.0"})
        resp.raise_for_status()
        return resp.text

    def _fetch_rss_sync(self, name: str, url: str) -> list[dict[str, Any]]:
        xml_text = self._http_get_text(url)
        root = ET.fromstring(xml_text)
        items: list[dict[str, Any]] = []
        for el in root.findall(".//item")[:20]:
            title = (el.findtext("title") or "").strip()
            if not title:
                continue
            link = (el.findtext("link") or "").strip()
            pub_date = (el.findtext("pubDate") or "").strip()
            source = (el.findtext("source") or name).strip()
            desc = re.sub(r"<[^>]+>", " ", el.findtext("description") or "").strip()
            items.append(
                {
                    "title": title,
                    "summary": desc[:350],
                    "source": source,
                    "provider": "rss",
                    "url": link,
                    "published_at": pub_date,
                }
            )
        return items

    def _fetch_gdelt_sync(self) -> list[dict[str, Any]]:
        url = "https://api.gdeltproject.org/api/v2/doc/doc"
        params = {
            "query": '("Federal Reserve" OR inflation OR CPI OR "interest rate" OR tariff OR OPEC OR bitcoin OR gold) sourcelang:eng',
            "mode": "ArtList",
            "maxrecords": 20,
            "format": "json",
        }
        data = self._http_get_json(url, params=params)
        out: list[dict[str, Any]] = []
        for art in (data or {}).get("articles", [])[:20]:
            title = (art.get("title") or "").strip()
            if not title:
                continue
            out.append(
                {
                    "title": title,
                    "summary": "",
                    "source": art.get("domain") or "GDELT",
                    "provider": "gdelt",
                    "url": art.get("url") or "",
                    "published_at": art.get("seendate") or "",
                }
            )
        return out

    def _fetch_newsapi_sync(self, api_key: str) -> list[dict[str, Any]]:
        url = "https://newsapi.org/v2/everything"
        params = {
            "q": "(Federal Reserve OR inflation OR CPI OR GDP OR bitcoin OR gold OR tariff)",
            "language": "en",
            "sortBy": "publishedAt",
            "pageSize": 25,
            "apiKey": api_key,
        }
        data = self._http_get_json(url, params=params)
        out: list[dict[str, Any]] = []
        for art in (data or {}).get("articles", []):
            title = (art.get("title") or "").strip()
            if not title or title == "[Removed]":
                continue
            out.append(
                {
                    "title": title,
                    "summary": art.get("description") or "",
                    "source": (art.get("source") or {}).get("name") or "NewsAPI",
                    "provider": "newsapi",
                    "url": art.get("url") or "",
                    "published_at": art.get("publishedAt") or "",
                }
            )
        return out

    def _fetch_alphavantage_sync(self, api_key: str) -> list[dict[str, Any]]:
        url = "https://www.alphavantage.co/query"
        params = {
            "function": "NEWS_SENTIMENT",
            "topics": "economy_macro,economy_monetary,financial_markets,blockchain",
            "limit": 25,
            "apikey": api_key,
        }
        data = self._http_get_json(url, params=params)
        out: list[dict[str, Any]] = []
        for art in (data or {}).get("feed", []):
            title = (art.get("title") or "").strip()
            if not title:
                continue
            out.append(
                {
                    "title": title,
                    "summary": art.get("summary") or "",
                    "source": art.get("source") or "AlphaVantage",
                    "provider": "alphavantage",
                    "url": art.get("url") or "",
                    "published_at": art.get("time_published") or "",
                    "sentiment_hint": art.get("overall_sentiment_score"),
                }
            )
        return out

    def _fetch_finnhub_news_and_calendar_sync(
        self, api_key: str
    ) -> tuple[list[dict[str, Any]], list[EconomicCalendarEvent]]:
        news_data = self._http_get_json(
            "https://finnhub.io/api/v1/news",
            params={"category": "general", "token": api_key},
        )
        articles: list[dict[str, Any]] = []
        if isinstance(news_data, list):
            for art in news_data[:25]:
                title = (art.get("headline") or "").strip()
                if not title:
                    continue
                articles.append(
                    {
                        "title": title,
                        "summary": art.get("summary") or "",
                        "source": art.get("source") or "Finnhub",
                        "provider": "finnhub",
                        "url": art.get("url") or "",
                        "published_at": art.get("datetime"),
                    }
                )

        cal_events: list[EconomicCalendarEvent] = []
        today = datetime.now(timezone.utc).date()
        cal_data = self._http_get_json(
            "https://finnhub.io/api/v1/calendar/economic",
            params={
                "from": (today - timedelta(days=2)).isoformat(),
                "to": (today + timedelta(days=3)).isoformat(),
                "token": api_key,
            },
        )
        for idx, ev in enumerate((cal_data or {}).get("economicCalendar", [])[:25]):
            title = str(ev.get("event") or "").strip()
            if not title:
                continue
            impact_raw = str(ev.get("impact") or "medium").upper()
            impact = "HIGH" if "HIGH" in impact_raw else "LOW" if "LOW" in impact_raw else "MEDIUM"
            actual = ev.get("actual")
            forecast = ev.get("estimate")
            surprise = "NEUTRAL"
            try:
                if actual is not None and forecast is not None:
                    a_val, f_val = float(actual), float(forecast)
                    is_inflation_or_unemp = bool(re.search(r"cpi|inflation|unemployment|jobless", title, re.I))
                    if a_val > f_val:
                        surprise = "BEARISH" if is_inflation_or_unemp else "BULLISH"
                    elif a_val < f_val:
                        surprise = "BULLISH" if is_inflation_or_unemp else "BEARISH"
            except (TypeError, ValueError):
                pass
            matched, _, _, _ = map_asset_correlations(title, "", self.tracked_assets)
            cal_events.append(
                EconomicCalendarEvent(
                    event_id=f"fh-cal-{idx}-{abs(hash(title)) % 100000}",
                    title=title,
                    country=str(ev.get("country") or "US"),
                    indicator=title[:40],
                    impact=impact,  # type: ignore[arg-type]
                    scheduled_utc=str(ev.get("time") or datetime.now(timezone.utc).isoformat()),
                    actual=str(actual) if actual is not None else None,
                    forecast=str(forecast) if forecast is not None else None,
                    previous=str(ev.get("prev")) if ev.get("prev") is not None else None,
                    surprise_direction=surprise,  # type: ignore[arg-type]
                    affected_assets=matched,
                    recency_weight=1.0,
                )
            )
        return articles, cal_events

    def ingest_live_sync(self) -> IngestionBatch:
        """Concurrently fetch all enabled providers via ThreadPoolExecutor (no OS event-loop socketpair)."""
        now = time.time()
        jobs: list[tuple[str, Any, tuple[Any, ...]]] = []

        for name, url in RSS_FEEDS:
            jobs.append((name, self._fetch_rss_sync, (name, url)))
        jobs.append(("GDELT", self._fetch_gdelt_sync, ()))

        newsapi_key = os.getenv("NEWSAPI_KEY", "").strip()
        av_key = os.getenv("ALPHAVANTAGE_API_KEY", "").strip()
        finnhub_key = os.getenv("FINNHUB_API_KEY", "").strip()

        if newsapi_key:
            jobs.append(("NewsAPI", self._fetch_newsapi_sync, (newsapi_key,)))
        if av_key:
            jobs.append(("AlphaVantage", self._fetch_alphavantage_sync, (av_key,)))
        if finnhub_key:
            jobs.append(("Finnhub", self._fetch_finnhub_news_and_calendar_sync, (finnhub_key,)))

        raw_articles: list[dict[str, Any]] = []
        cal_events: list[EconomicCalendarEvent] = []
        provider_errors: list[str] = []

        with ThreadPoolExecutor(max_workers=min(8, max(1, len(jobs)))) as pool:
            future_map = {pool.submit(fn, *args): label for label, fn, args in jobs}
            for fut in as_completed(future_map):
                label = future_map[fut]
                try:
                    res = fut.result()
                    if label == "Finnhub" and isinstance(res, tuple):
                        raw_articles.extend(res[0])
                        cal_events.extend(res[1])
                    elif isinstance(res, list):
                        raw_articles.extend(res)
                except Exception as exc:
                    provider_errors.append(f"{label}: {str(exc)[:120]}")

        articles, stats = preprocess_articles(
            raw_articles,
            tracked_assets=self.tracked_assets,
            now_ts=now,
            max_age_hours=self.max_age_hours,
            half_life_hours=self.half_life_hours,
        )
        stats.calendar_events_count = len(cal_events)
        stats.provider_errors = provider_errors

        return IngestionBatch(
            fetched_at_utc=datetime.fromtimestamp(now, tz=timezone.utc).isoformat().replace("+00:00", "Z"),
            articles=articles,
            calendar_events=cal_events,
            stats=stats,
        )

    async def ingest_live(self) -> IngestionBatch:
        """Concurrently fetch all enabled news & economic calendar providers with fallback resilience."""
        try:
            asyncio.get_running_loop()
            in_async_loop = True
        except RuntimeError:
            in_async_loop = False

        if not in_async_loop:
            return self.ingest_live_sync()

        now = time.time()
        tasks: list[tuple[str, Any]] = []

        for name, url in RSS_FEEDS:
            tasks.append((name, asyncio.to_thread(self._fetch_rss_sync, name, url)))
        tasks.append(("GDELT", asyncio.to_thread(self._fetch_gdelt_sync)))

        newsapi_key = os.getenv("NEWSAPI_KEY", "").strip()
        av_key = os.getenv("ALPHAVANTAGE_API_KEY", "").strip()
        finnhub_key = os.getenv("FINNHUB_API_KEY", "").strip()

        if newsapi_key:
            tasks.append(("NewsAPI", asyncio.to_thread(self._fetch_newsapi_sync, newsapi_key)))
        if av_key:
            tasks.append(("AlphaVantage", asyncio.to_thread(self._fetch_alphavantage_sync, av_key)))
        if finnhub_key:
            tasks.append(("Finnhub", asyncio.to_thread(self._fetch_finnhub_news_and_calendar_sync, finnhub_key)))

        results = await asyncio.gather(*(t[1] for t in tasks), return_exceptions=True)

        raw_articles: list[dict[str, Any]] = []
        cal_events: list[EconomicCalendarEvent] = []
        provider_errors: list[str] = []

        for (label, _), res in zip(tasks, results):
            if isinstance(res, Exception):
                provider_errors.append(f"{label}: {str(res)[:120]}")
                continue
            if label == "Finnhub" and isinstance(res, tuple):
                raw_articles.extend(res[0])
                cal_events.extend(res[1])
            elif isinstance(res, list):
                raw_articles.extend(res)

        articles, stats = preprocess_articles(
            raw_articles,
            tracked_assets=self.tracked_assets,
            now_ts=now,
            max_age_hours=self.max_age_hours,
            half_life_hours=self.half_life_hours,
        )
        stats.calendar_events_count = len(cal_events)
        stats.provider_errors = provider_errors

        return IngestionBatch(
            fetched_at_utc=datetime.fromtimestamp(now, tz=timezone.utc).isoformat().replace("+00:00", "Z"),
            articles=articles,
            calendar_events=cal_events,
            stats=stats,
        )

    def ingest_injected(
        self,
        raw_articles: list[dict[str, Any]],
        raw_calendar: list[dict[str, Any]] | None = None,
        now_ts: float | None = None,
    ) -> IngestionBatch:
        """Deterministic preprocessing path for replay/simulation and breaking-event injection."""
        ref_now = now_ts if now_ts is not None else time.time()
        articles, stats = preprocess_articles(
            raw_articles,
            tracked_assets=self.tracked_assets,
            now_ts=ref_now,
            max_age_hours=self.max_age_hours,
            half_life_hours=self.half_life_hours,
        )
        cal_events: list[EconomicCalendarEvent] = []
        for idx, ev in enumerate(raw_calendar or []):
            title = str(ev.get("title") or ev.get("event") or "").strip()
            if not title:
                continue
            matched, _, _, _ = map_asset_correlations(title, "", self.tracked_assets)
            cal_events.append(
                EconomicCalendarEvent(
                    event_id=str(ev.get("event_id") or f"sim-cal-{idx}"),
                    title=title,
                    country=str(ev.get("country") or "US"),
                    indicator=str(ev.get("indicator") or title[:40]),
                    impact=ev.get("impact") or "HIGH",
                    scheduled_utc=str(
                        ev.get("scheduled_utc")
                        or datetime.fromtimestamp(ref_now, tz=timezone.utc).isoformat().replace("+00:00", "Z")
                    ),
                    actual=ev.get("actual"),
                    forecast=ev.get("forecast"),
                    previous=ev.get("previous"),
                    surprise_direction=ev.get("surprise_direction") or "NEUTRAL",
                    affected_assets=ev.get("affected_assets") or matched,
                    recency_weight=float(ev.get("recency_weight") or 1.0),
                )
            )
        stats.calendar_events_count = len(cal_events)
        return IngestionBatch(
            fetched_at_utc=datetime.fromtimestamp(ref_now, tz=timezone.utc).isoformat().replace("+00:00", "Z"),
            articles=articles,
            calendar_events=cal_events,
            stats=stats,
        )

    async def ingest(
        self,
        tracked_assets: list[str] | None = None,
        include_live_feeds: bool = True,
        injected_articles: list[dict[str, Any]] | None = None,
        injected_calendar: list[dict[str, Any]] | None = None,
    ) -> IngestionBatch:
        """Unified async ingestion entry point combining live feeds and/or injected items."""
        if tracked_assets:
            self.tracked_assets = list(tracked_assets)

        if not include_live_feeds:
            return self.ingest_injected(
                raw_articles=list(injected_articles or []),
                raw_calendar=list(injected_calendar or []),
            )

        live_batch = await self.ingest_live()
        if not injected_articles and not injected_calendar:
            return live_batch

        inj_batch = self.ingest_injected(
            raw_articles=list(injected_articles or []),
            raw_calendar=list(injected_calendar or []),
        )
        merged_articles = inj_batch.articles + live_batch.articles
        merged_cal = inj_batch.calendar_events + live_batch.calendar_events
        merged_stats = IngestionStats(
            raw_articles_count=live_batch.stats.raw_articles_count + inj_batch.stats.raw_articles_count,
            deduplicated_count=live_batch.stats.deduplicated_count + inj_batch.stats.deduplicated_count,
            stale_filtered_count=live_batch.stats.stale_filtered_count + inj_batch.stats.stale_filtered_count,
            kept_articles_count=len(merged_articles),
            calendar_events_count=len(merged_cal),
            high_impact_breaking_count=sum(1 for a in merged_articles if a.is_breaking_high_impact),
            active_providers=sorted(
                set(live_batch.stats.active_providers) | set(inj_batch.stats.active_providers)
            ),
            provider_errors=live_batch.stats.provider_errors,
        )
        return IngestionBatch(
            fetched_at_utc=inj_batch.fetched_at_utc,
            articles=merged_articles,
            calendar_events=merged_cal,
            stats=merged_stats,
        )
