"""미국 SEC 공시와 NAVER 뉴스를 해외주식 타임머신 사건 형식으로 변환한다."""

import html
import re
import time
from datetime import date, timedelta
from email.utils import parsedate_to_datetime

import httpx

from app.core.config import settings
from app.history.events import merge_events

EDUCATIONAL_NOTE = "공시·뉴스와 주가 움직임을 함께 살펴보는 학습 자료이며, 인과관계를 단정하지 않습니다."
TAG_RE = re.compile(r"<[^>]+>")
MAJOR_TERMS = (
    "실적",
    "매출",
    "영업이익",
    "투자",
    "인수",
    "합병",
    "분할",
    "배당",
    "출시",
    "계약",
    "소송",
    "earnings",
    "revenue",
    "acquisition",
    "merger",
    "dividend",
)
MAJOR_FORMS = {"10-K", "10-Q", "8-K", "6-K", "20-F", "40-F"}
MAX_SEC_EVENTS = 3
MAX_NEWS_EVENTS = 3
EVENT_CACHE_SECONDS = 10 * 60
_EVENT_CACHE: dict[str, tuple[float, list[dict]]] = {}


def _text(value: str | None, limit: int = 300) -> str:
    cleaned = TAG_RE.sub("", html.unescape(value or ""))
    return " ".join(cleaned.split())[:limit]


def _period(start: date | None, end: date | None) -> tuple[date, date]:
    period_end = end or date.today()
    return start or period_end - timedelta(days=90), period_end


def _valid_url(value: str | None) -> str:
    return value if value and value.startswith(("https://", "http://")) else ""


def _filing_summary(form: str) -> str:
    descriptions = {
        "10-K": "회사의 연간 실적·재무상태·주요 위험을 정리한 연차보고서입니다.",
        "10-Q": "최근 분기의 실적과 재무상태를 정리한 분기보고서입니다.",
        "8-K": "실적 발표, 계약, 경영진 변경 등 중요한 수시 사건을 알리는 공시입니다.",
        "6-K": "미국 밖에 본사를 둔 기업이 중요한 경영 정보를 미국 시장에 알리는 공시입니다.",
        "20-F": "미국 밖에 본사를 둔 기업의 연간 실적·재무상태를 정리한 보고서입니다.",
        "40-F": "캐나다 기업이 미국 시장에 제출하는 연차보고서입니다.",
    }
    return f"{descriptions.get(form, '기업이 SEC에 제출한 공식 공시입니다.')} 정확한 내용은 원문에서 확인하세요."


async def _sec_cik(symbol: str, client: httpx.AsyncClient) -> str | None:
    response = await client.get("https://www.sec.gov/files/company_tickers.json")
    response.raise_for_status()
    symbol = symbol.upper()
    for row in response.json().values():
        if str(row.get("ticker", "")).upper() == symbol:
            return str(row["cik_str"]).zfill(10)
    return None


async def fetch_sec_filings(
    symbol: str,
    start: date | None,
    end: date | None,
    client: httpx.AsyncClient,
) -> list[dict]:
    """SEC EDGAR에서 주요 정기·수시 공시를 최대 3건 가져온다."""
    if not settings.sec_user_agent:
        return []
    cik = await _sec_cik(symbol, client)
    if not cik:
        return []
    response = await client.get(f"https://data.sec.gov/submissions/CIK{cik}.json")
    response.raise_for_status()
    recent = response.json().get("filings", {}).get("recent", {})
    period_start, period_end = _period(start, end)
    rows = zip(
        recent.get("accessionNumber", []),
        recent.get("filingDate", []),
        recent.get("form", []),
        recent.get("primaryDocument", []),
        strict=False,
    )
    events = []
    for accession, filed, form, document in rows:
        try:
            filed_date = date.fromisoformat(filed)
        except (TypeError, ValueError):
            continue
        if form not in MAJOR_FORMS or not period_start <= filed_date <= period_end:
            continue
        accession_compact = accession.replace("-", "")
        url = f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{accession_compact}/{document}"
        events.append(
            {
                "id": f"sec-{accession}",
                "date": filed,
                "symbol": symbol.upper(),
                "category": "공시",
                "title": f"SEC {form} 공시",
                "summary": _filing_summary(form),
                "impact": "mixed",
                "source_name": "SEC EDGAR",
                "source_url": url,
                "educational_note": EDUCATIONAL_NOTE,
            }
        )
        if len(events) >= MAX_SEC_EVENTS:
            break
    return events


async def fetch_overseas_news(
    symbol: str,
    company_name: str,
    start: date | None,
    end: date | None,
    client: httpx.AsyncClient,
) -> list[dict]:
    """NAVER 뉴스에서 해외기업의 핵심 기사만 최대 3건 가져온다."""
    if not settings.naver_news_client_id or not settings.naver_news_client_secret:
        return []
    period_start, period_end = _period(start, end)
    response = await client.get(
        "https://naverapihub.apigw.ntruss.com/search/v1/news",
        params={"query": f"{company_name} {symbol}", "display": 100, "start": 1, "sort": "date", "format": "json"},
        headers={
            "X-NCP-APIGW-API-KEY-ID": settings.naver_news_client_id,
            "X-NCP-APIGW-API-KEY": settings.naver_news_client_secret,
        },
    )
    response.raise_for_status()
    events = []
    for index, item in enumerate(response.json().get("items", [])):
        try:
            published = parsedate_to_datetime(item["pubDate"]).date()
        except (KeyError, TypeError, ValueError):
            continue
        if not period_start <= published <= period_end:
            continue
        title = _text(item.get("title"), 160)
        summary = _text(item.get("description"))
        title_folded = title.casefold()
        company_terms = {symbol.casefold(), company_name.casefold()}
        company_terms.update(part.casefold() for part in company_name.split() if len(part) >= 2)
        if not any(term in title_folded for term in company_terms):
            continue
        searchable = f"{title} {summary}".casefold()
        if not any(term.casefold() in searchable for term in MAJOR_TERMS):
            continue
        source_url = _valid_url(item.get("originallink")) or _valid_url(item.get("link"))
        if not source_url:
            continue
        events.append(
            {
                "id": f"naver-us-{symbol}-{published:%Y%m%d}-{index}",
                "date": published.isoformat(),
                "symbol": symbol.upper(),
                "category": "뉴스",
                "title": title,
                "summary": summary or "기사 원문에서 자세한 내용을 확인하세요.",
                "impact": "mixed",
                "source_name": "NAVER 뉴스",
                "source_url": source_url,
                "educational_note": EDUCATIONAL_NOTE,
            }
        )
        if len(events) >= MAX_NEWS_EVENTS:
            break
    return events


async def load_overseas_events(
    symbol: str,
    company_name: str,
    start: date | None = None,
    end: date | None = None,
) -> list[dict]:
    """외부 서비스 하나가 실패해도 수집된 해외 사건만 반환한다."""
    if not settings.external_events_enabled:
        return []
    cache_key = symbol.upper()
    cached = _EVENT_CACHE.get(cache_key)
    if cached and cached[0] > time.monotonic():
        events = cached[1]
        start_iso = start.isoformat() if start else None
        end_iso = end.isoformat() if end else None
        return [
            event
            for event in events
            if (start_iso is None or event["date"] >= start_iso) and (end_iso is None or event["date"] <= end_iso)
        ]

    # 직접 매매에서 하루씩 이동할 때 외부 API를 매번 호출하지 않도록 넓은 기간을 한 번 받아 캐시한다.
    fetch_end = date.today()
    fetch_start = fetch_end - timedelta(days=730)
    groups: list[list[dict]] = []
    headers = {"User-Agent": settings.sec_user_agent} if settings.sec_user_agent else {}
    async with httpx.AsyncClient(timeout=7, follow_redirects=True, headers=headers) as client:
        for loader in (
            lambda: fetch_sec_filings(symbol, fetch_start, fetch_end, client),
            lambda: fetch_overseas_news(symbol, company_name, fetch_start, fetch_end, client),
        ):
            try:
                groups.append(await loader())
            except (httpx.HTTPError, KeyError, TypeError, ValueError):
                continue
    events = merge_events(*groups)
    _EVENT_CACHE[cache_key] = (time.monotonic() + EVENT_CACHE_SECONDS, events)
    start_iso = start.isoformat() if start else None
    end_iso = end.isoformat() if end else None
    return [
        event
        for event in events
        if (start_iso is None or event["date"] >= start_iso) and (end_iso is None or event["date"] <= end_iso)
    ]
