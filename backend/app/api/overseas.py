"""교육용 해외주식 조회: 한국투자 지연 시세 + 공개 기준환율."""

from datetime import datetime
from typing import Literal
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.api.strategies import SessionDep
from app.auth.deps import CurrentUser
from app.history.kis_minutes import KisMinuteError
from app.overseas import account

router = APIRouter(prefix="/overseas", tags=["overseas"])
POPULAR = (
    ("AAPL", "Apple", "NAS"),
    ("MSFT", "Microsoft", "NAS"),
    ("NVDA", "NVIDIA", "NAS"),
    ("TSLA", "Tesla", "NAS"),
    ("AMZN", "Amazon", "NAS"),
)
POPULAR_BY_SYMBOL = {symbol: (name, exchange) for symbol, name, exchange in POPULAR}


class OrderIn(BaseModel):
    symbol: str = Field(pattern=r"^[A-Z]{1,5}$")
    side: Literal["buy", "sell"]
    quantity: int = Field(ge=1, le=10_000)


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


async def _quotes(request: Request, symbols: list[str]) -> dict[str, dict]:
    result = {}
    for symbol in symbols:
        meta = POPULAR_BY_SYMBOL.get(symbol)
        if meta is None:
            continue
        try:
            quote = await request.app.state.kis_minutes.overseas_quote(symbol, meta[1])
        except KisMinuteError:
            quote = None
        if quote and quote.get("price"):
            result[symbol] = quote
    return result


@router.get("/overview")
async def overview(request: Request, user: CurrentUser):
    rate, rate_date = await usd_krw_rate()
    rows = []
    for symbol, name, market in POPULAR:
        try:
            quote = await request.app.state.kis_minutes.overseas_quote(symbol, market)
        except KisMinuteError:
            quote = None
        quote = quote or {"symbol": symbol, "exchange": market, "price": None, "source": None}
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


@router.get("/account")
async def get_account(request: Request, s: SessionDep, user: CurrentUser):
    from app.overseas.models import OverseasPosition

    held = [
        row.symbol
        for row in s.query(OverseasPosition).filter(OverseasPosition.user_id == user["id"]).all()
    ]
    return account.snapshot(s, user["id"], await _quotes(request, held))


@router.post("/orders", status_code=201)
async def create_order(body: OrderIn, request: Request, s: SessionDep, user: CurrentUser):
    meta = POPULAR_BY_SYMBOL.get(body.symbol)
    if meta is None:
        raise HTTPException(404, "지원하지 않는 해외 종목입니다")
    quotes = await _quotes(request, [body.symbol])
    quote = quotes.get(body.symbol)
    if not quote:
        raise HTTPException(503, "해외주식 현재가를 확인할 수 없습니다")
    try:
        trade = account.place_order(s, user["id"], body.symbol, body.side, body.quantity, quote["price"])
    except account.OrderRejected as exc:
        raise HTTPException(400, str(exc)) from exc
    return account.trade_out(trade)


@router.post("/account/reset")
def reset_account(s: SessionDep, user: CurrentUser):
    return account.reset(s, user["id"])


@router.get("/chart/{symbol}")
async def chart(symbol: str, request: Request, user: CurrentUser):
    meta = POPULAR_BY_SYMBOL.get(symbol)
    if meta is None:
        raise HTTPException(404, "지원하지 않는 해외 종목입니다")
    try:
        return await request.app.state.kis_minutes.overseas_daily(symbol, meta[1])
    except KisMinuteError as exc:
        raise HTTPException(502, str(exc)) from exc
