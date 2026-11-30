"""교육용 해외주식 조회: 한국투자 지연 시세 + 공개 기준환율."""

import zipfile
from datetime import datetime, timezone
from typing import Literal
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.api.strategies import SessionDep
from app.auth.deps import CurrentUser
from app.core.config import settings
from app.history.kis_minutes import KisMinuteError
from app.overseas import account
from app.overseas.master import OverseasMaster
from app.strategy.engine import push_alert

router = APIRouter(prefix="/overseas", tags=["overseas"])
POPULAR = (
    ("AAPL", "Apple", "NAS"),
    ("MSFT", "Microsoft", "NAS"),
    ("NVDA", "NVIDIA", "NAS"),
    ("TSLA", "Tesla", "NAS"),
    ("AMZN", "Amazon", "NAS"),
    ("GOOGL", "Alphabet", "NAS"),
    ("META", "Meta Platforms", "NAS"),
    ("AVGO", "Broadcom", "NAS"),
    ("NFLX", "Netflix", "NAS"),
    ("AMD", "AMD", "NAS"),
    ("COST", "Costco", "NAS"),
    ("ADBE", "Adobe", "NAS"),
    ("PEP", "PepsiCo", "NAS"),
    ("CSCO", "Cisco", "NAS"),
    ("INTC", "Intel", "NAS"),
    ("JPM", "JPMorgan Chase", "NYS"),
    ("V", "Visa", "NYS"),
    ("MA", "Mastercard", "NYS"),
    ("WMT", "Walmart", "NYS"),
    ("KO", "Coca-Cola", "NYS"),
    ("DIS", "Walt Disney", "NYS"),
)
POPULAR_BY_SYMBOL = {symbol: (name, exchange) for symbol, name, exchange in POPULAR}
master = OverseasMaster()


async def _meta(symbol: str) -> tuple[str, str] | None:
    try:
        found = await master.get(symbol)
    except (httpx.HTTPError, OSError, ValueError, zipfile.BadZipFile):
        found = None
    return (found["name"], found["exchange"]) if found else POPULAR_BY_SYMBOL.get(symbol)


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
        meta = await _meta(symbol)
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
async def overview(request: Request, user: CurrentUser, q: str = "", exchange: str = "", limit: int = 20):
    rate, rate_date = await usd_krw_rate()
    candidates = []
    source = "popular"
    master_failed = False
    try:
        if q or exchange:
            candidates = await master.search(q, exchange, min(max(limit, 1), 30))
            source = "kis_master"
    except (httpx.HTTPError, OSError, ValueError, zipfile.BadZipFile):
        source = "fallback"
        master_failed = True
    if (not q and not exchange) or master_failed:
        candidates = [
            {"symbol": symbol, "name": name, "exchange": market}
            for symbol, name, market in POPULAR
            if not exchange or exchange == market
        ][: min(max(limit, 1), 30)]
    rows = []
    for item in candidates:
        symbol, name, market = item["symbol"], item["name"], item["exchange"]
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
        "stock_source": source,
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
    meta = await _meta(body.symbol)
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
    result = account.trade_out(trade)
    side = "매수" if body.side == "buy" else "매도"
    await push_alert(
        request.app.state.redis,
        {
            "type": "order",
            "market": "overseas",
            "user_id": user["id"],
            "symbol": body.symbol,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "message": f"[해외 모의] {meta[0]} {body.quantity}주 {side} @ ${quote['price']:,.2f}",
        },
    )
    return result


@router.post("/account/reset")
def reset_account(s: SessionDep, user: CurrentUser):
    return account.reset(s, user["id"])


@router.get("/chart/{symbol}")
async def chart(symbol: str, request: Request, user: CurrentUser):
    meta = await _meta(symbol)
    if meta is None:
        raise HTTPException(404, "지원하지 않는 해외 종목입니다")
    try:
        return await request.app.state.kis_minutes.overseas_daily(symbol, meta[1])
    except KisMinuteError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.get("/anomalies/{symbol}")
async def anomalies(symbol: str, request: Request, user: CurrentUser):
    """선택한 미국 종목의 실제 일봉을 AI 룰 서비스로 검사한다."""
    meta = await _meta(symbol)
    if meta is None:
        raise HTTPException(404, "지원하지 않는 해외 종목입니다")
    try:
        bars = await request.app.state.kis_minutes.overseas_daily(symbol, meta[1])
    except KisMinuteError as exc:
        raise HTTPException(502, str(exc)) from exc
    if len(bars) < 4:
        return []
    body = {
        "bars": [
            {"timestamp": row["date"], "price": row["close"], "volume": row["volume"]}
            for row in bars
        ],
        "price_change_pct": 5.0,
        "volume_ratio": 3.0,
    }
    try:
        async with httpx.AsyncClient(timeout=3) as client:
            response = await client.post(f"{settings.ai_service_url}/detect", json=body)
            response.raise_for_status()
            raw_items = response.json()["anomalies"]
    except (httpx.HTTPError, KeyError, TypeError, ValueError):
        return []

    prices = {row["date"]: row["close"] for row in bars}
    points = {
        "price_jump": 60,
        "volume_spike": 50,
        "thin_volume_move": 60,
        "closing_move": 70,
        "wash_trade": 80,
        "spoofing": 80,
        "orderbook_imbalance": 40,
    }
    result = []
    for item in raw_items[-30:]:
        score = points.get(item.get("type"), 40)
        level = "danger" if score >= 80 else "warning" if score >= 60 else "caution"
        result.append(
            {
                "type": "anomaly",
                "market": "overseas",
                "symbol": symbol,
                "name": meta[0],
                "timestamp": item.get("timestamp"),
                "tick_time": item.get("timestamp"),
                "price": prices.get(item.get("timestamp"), 0),
                "level": level,
                "score": score,
                "reasons": [
                    {"method": "rule", "message": item.get("message", "이상 시세 패턴"), "points": score}
                ],
            }
        )
    return list(reversed(result))
