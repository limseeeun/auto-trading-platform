import re

from fastapi import APIRouter, HTTPException, Request

from app.kiwoom import orderbook as kiwoom_orderbook
from app.kiwoom import platform
from app.kiwoom.client import KiwoomError
from app.kiwoom.watch import touch
from app.market import limits as price_limits
from app.market import session as market_session
from app.market.cache import get_latest, get_ticks
from app.stocks.service import StockNotFound
from app.strategy.indicators import chart_series, clean

router = APIRouter(prefix="/market", tags=["market"])
CODE_RE = re.compile(r"^[0-9A-Z]{6}$")


def _check_code(symbol: str) -> str:
    if not CODE_RE.match(symbol):
        raise HTTPException(422, "종목코드는 6자리입니다 (예: 005930)")
    return symbol


@router.post("/watch/{symbol}")
async def watch(symbol: str, request: Request):
    """이 종목을 보고 있다고 알림 → 실시간 구독 대상에 포함 (화면에서 60초마다 호출)"""
    await touch(request.app.state.redis, _check_code(symbol))
    return {"symbol": symbol, "watching": True}


async def get_quote(app_state, symbol: str) -> dict | None:
    """현재가 (StockService: 키움 ka10095 5초 캐시, 키가 없으면 가상 시세). 없으면 None"""
    # 테스트·이전 코드가 키움 StockService를 stocks에 직접 넣은 경우도 호환한다.
    service = app_state.stocks if app_state.stocks.kiwoom else app_state.real_stocks
    return (await service.quotes([symbol])).get(symbol)


@router.get("/session")
def session_status():
    """한국거래소 정규장 운영 상태 (실거래 주문 가능 여부). 가상계좌는 24시간 주문할 수 있다"""
    return market_session.status()


@router.get("/quote/{symbol}")
async def quote(symbol: str, request: Request):
    """종목 현재가 (실거래 화면에서 종목을 열 때). 조회하면서 실시간 구독 대상에도 넣는다

    종목 검색은 /stocks/search (가상계좌 연습과 같은 전 종목 목록)
    """
    _check_code(symbol)
    try:
        await request.app.state.stocks.info(symbol)
    except StockNotFound as e:
        raise HTTPException(404, "없는 종목이에요") from e
    await touch(request.app.state.redis, symbol)
    q = await get_quote(request.app.state, symbol)
    if not q or not q.get("price"):
        raise HTTPException(404, "시세가 없습니다")
    return q


@router.get("/orderbook/{symbol}")
async def orderbook(symbol: str, request: Request):
    """키움 실시간 호가 10단계 (실거래 화면). 팀 키가 없으면 503"""
    _check_code(symbol)
    client = platform.team_client()
    if not client or not client.enabled:
        raise HTTPException(503, "키움 키가 없어 호가를 볼 수 없어요")
    try:
        data, _ = await client.call(kiwoom_orderbook.API_ID, kiwoom_orderbook.PATH, {"stk_cd": symbol})
        book = kiwoom_orderbook.build(symbol, data)
    except KiwoomError as e:
        raise HTTPException(502, f"키움 호가 조회 실패: [{e.code}] {e.message}") from e
    except ValueError as e:
        raise HTTPException(503, str(e)) from e
    base, limits = await kiwoom_limits(request.app.state, symbol)
    return {**price_limits.clip_book(book, limits), **price_limits.fields(limits, base)}


async def kiwoom_limits(app_state, symbol: str) -> tuple[float | None, tuple[int, int] | None]:
    """실거래 종목의 (기준가 = 전일 종가, (하한가, 상한가)). 시세를 모르면 (None, None)"""
    try:
        base = price_limits.base_from_quote(await get_quote(app_state, symbol))
    except Exception:  # noqa: BLE001 - 시세 조회가 실패해도 호가창·주문은 보여 준다 (키움 서버가 다시 검사한다)
        base = None
    return base, price_limits.price_limits(base)


@router.get("/prices")
async def prices(request: Request):
    """전 종목 최신 시세"""
    return await get_latest(request.app.state.redis)


@router.get("/ticks/{symbol}")
async def ticks(symbol: str, request: Request, limit: int = 50):
    """종목별 최근 시세"""
    return await get_ticks(request.app.state.redis, symbol, min(limit, 300))


@router.get("/chart/{symbol}")
async def chart(symbol: str, request: Request, limit: int = 120):
    """차트용 시세 + 보조지표 시계열 (가격, SMA5, SMA20, 볼린저밴드, RSI)

    지표는 최근 300개로 계산한 뒤 마지막 limit개만 돌려준다 (앞부분 NaN 최소화).
    """
    rows = await get_ticks(request.app.state.redis, symbol, 300)
    if not rows:
        return []
    closes = [t["price"] for t in rows]
    series = chart_series(closes)
    start = max(0, len(rows) - min(limit, 300))
    return [
        {"timestamp": t["timestamp"], "price": t["price"], "volume": t["volume"],
         **{k: clean(v[i]) for k, v in series.items()}}
        for i, t in enumerate(rows) if i >= start
    ]
