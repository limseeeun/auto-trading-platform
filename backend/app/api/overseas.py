"""교육용 해외주식 조회: 한국투자 지연 시세 + 공개 기준환율."""

from datetime import datetime
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, Request

from app.auth.deps import CurrentUser
from app.history.kis_minutes import KisMinuteError

router = APIRouter(prefix="/overseas", tags=["overseas"])
POPULAR = (
    ("AAPL", "Apple", "NAS"),
    ("MSFT", "Microsoft", "NAS"),
    ("NVDA", "NVIDIA", "NAS"),
    ("TSLA", "Tesla", "NAS"),
    ("AMZN", "Amazon", "NAS"),
)


def us_market_open(now: datetime | None = None) -> bool:
    zone = ZoneInfo("America/New_York")
    now = (now or datetime.now(zone)).astimezone(zone)
    minutes = now.hour * 60 + now.minute
    return now.weekday() < 5 and 570 <= minutes < 960


async def usd_krw_rate() -> tuple[float | None, str | None]:
    try:
        async with httpx.AsyncClient(timeout=8) as client:
            response = await client.get("https://api.frankfurter.dev/v2/rate/USD/KRW")
            response.raise_for_status()
            payload = response.json()
        return float(payload["rate"]), str(payload.get("date") or "")
    except (httpx.HTTPError, KeyError, TypeError, ValueError):
        return None, None


@router.get("/overview")
async def overview(request: Request, user: CurrentUser):
    rate, rate_date = await usd_krw_rate()
    rows = []
    for symbol, name, exchange in POPULAR:
        try:
            quote = await request.app.state.kis_minutes.overseas_quote(symbol, exchange)
        except KisMinuteError:
            quote = None
        quote = quote or {"symbol": symbol, "exchange": exchange, "price": None, "source": None}
        price_krw = round(quote["price"] * rate) if quote.get("price") and rate else None
        quote.update({"name": name, "price_krw": price_krw})
        rows.append(quote)
    return {
        "market": "미국",
        "market_open": us_market_open(),
        "delayed": True,
        "usd_krw": rate,
        "rate_date": rate_date,
        "stocks": rows,
    }
