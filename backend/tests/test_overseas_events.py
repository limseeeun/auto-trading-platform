from datetime import date

import httpx
import pytest

from app.history.overseas_events import fetch_overseas_news, fetch_sec_filings


@pytest.mark.asyncio
async def test_sec_filing_is_converted(monkeypatch):
    monkeypatch.setattr("app.history.overseas_events.settings.sec_user_agent", "project test@example.com")

    def handler(request):
        if request.url.path.endswith("company_tickers.json"):
            return httpx.Response(200, json={"0": {"cik_str": 320193, "ticker": "AAPL", "title": "Apple Inc."}})
        assert request.url.path.endswith("CIK0000320193.json")
        return httpx.Response(
            200,
            json={
                "filings": {
                    "recent": {
                        "accessionNumber": ["0000320193-24-000123"],
                        "filingDate": ["2024-04-25"],
                        "form": ["10-Q"],
                        "primaryDocument": ["aapl-20240330.htm"],
                    }
                }
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        events = await fetch_sec_filings("AAPL", date(2024, 4, 1), date(2024, 4, 30), client)
    assert events[0]["date"] == "2024-04-25"
    assert events[0]["source_name"] == "SEC EDGAR"
    assert events[0]["category"] == "공시"


@pytest.mark.asyncio
async def test_overseas_news_filters_core_articles(monkeypatch):
    monkeypatch.setattr("app.history.overseas_events.settings.naver_news_client_id", "naver-id")
    monkeypatch.setattr("app.history.overseas_events.settings.naver_news_client_secret", "naver-secret")

    response = {
        "items": [
            {
                "title": "<b>애플</b> 분기 실적 발표",
                "description": "매출과 실적을 발표했습니다.",
                "originallink": "https://example.com/apple",
                "pubDate": "Thu, 25 Apr 2024 09:00:00 +0900",
            }
        ]
    }
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=response))
    async with httpx.AsyncClient(transport=transport) as client:
        events = await fetch_overseas_news("AAPL", "애플", date(2024, 4, 1), date(2024, 4, 30), client)
    assert events[0]["title"] == "애플 분기 실적 발표"
    assert events[0]["source_name"] == "NAVER 뉴스"
