"""타임머신 트레이딩 API (과거 시세, 자동 백테스트, 직접 매매 세션)"""

import json
from datetime import date, timedelta
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth.deps import CurrentUser
from app.backtest.engine import run_backtest
from app.backtest.presets import PRESETS
from app.core.config import settings
from app.db import get_session
from app.history.events import load_events, merge_events
from app.history.external_events import fetch_disclosure_preview, load_external_events
from app.history.overseas_events import load_overseas_events
from app.history.public_data import PublicDataError
from app.history.service import SEED_START, load_bars, seed_symbol, symbols_summary, sync_public_bars
from app.market.sources import DEFAULT_SYMBOLS, MOCK_START_PRICE
from app.overseas.master import OverseasMaster
from app.stocks.service import StockNotFound
from app.strategy.indicators import chart_series, clean
from app.strategy.schemas import Condition
from app.timemachine import session as tm
from app.timemachine.review import ReviewConfig, review

router = APIRouter(tags=["time-machine"])
SessionDep = Annotated[Session, Depends(get_session)]
TTL = 24 * 3600
OVERSEAS_HISTORY_DAYS = 365 * 3  # 해외주식 타임머신에 제공하는 과거 기간
overseas_master = OverseasMaster()


def _bars_or_404(s: Session, symbol: str) -> list[dict]:
    bars = load_bars(s, symbol)
    if not bars:
        raise HTTPException(404, "해당 종목의 과거 시세가 없습니다")
    return bars


async def _stock(request: Request, symbol: str) -> dict | None:
    """전 종목 목록에서 종목 정보를 찾는다 (자동매매·실거래 종목 검색과 같은 목록). 없으면 None"""
    try:
        return await request.app.state.stocks.info(symbol)
    except StockNotFound:
        return None


async def _name(request: Request, symbol: str) -> str:
    if symbol in DEFAULT_SYMBOLS:
        return DEFAULT_SYMBOLS[symbol][0]
    row = await _stock(request, symbol)
    return row["name"] if row else symbol


async def _refresh_history(request: Request, s: Session, symbol: str, start: date, end: date) -> None:
    """공공데이터 키가 있으면 실제 일봉으로 갱신하고, 실패하면 저장된 교육용 데이터로 계속한다.

    기본 종목이 아닌 상장 종목인데 실제 일봉을 못 받았으면 가상 일봉을 채워서 그 종목으로도 연습할 수 있게 한다.
    """
    try:
        await sync_public_bars(s, request.app.state.public_stocks, symbol, start, end)
    except (PublicDataError, OSError, ValueError):
        s.rollback()
    if symbol not in DEFAULT_SYMBOLS and not load_bars(s, symbol) and await _stock(request, symbol):
        seed_symbol(s, symbol, MOCK_START_PRICE)


# ---------- 과거 시세 (#9) ----------
@router.get("/history/symbols")
async def history_symbols(request: Request, s: SessionDep):
    """과거 시세가 있는 종목과 기간 (한 번이라도 불러온 종목 포함)"""
    rows = symbols_summary(s)
    for r in rows:
        r["name"] = await _name(request, r["symbol"])
    return rows


async def _events(symbol: str, start: date | None = None, end: date | None = None) -> list[dict]:
    return merge_events(load_events(symbol, start, end), await load_external_events(symbol, start, end))


async def _overseas_bars(request: Request, symbol: str, exchange: str) -> list[dict]:
    """해외주식 타임머신용 실제 일봉. 한국투자 API를 여러 번 이어 조회해 최근 3년치를 받는다."""
    since = date.today() - timedelta(days=OVERSEAS_HISTORY_DAYS)
    return await request.app.state.kis_minutes.overseas_daily(symbol, exchange, since=since)


async def _overseas_events(symbol: str, name: str, start: date | None = None, end: date | None = None) -> list[dict]:
    return await load_overseas_events(symbol, name, start, end)


@router.get("/history/{symbol}/events")
async def history_events(symbol: str, start: date | None = None, end: date | None = None):
    """공식 발표를 바탕으로 정리한 종목·시장 주요 사건"""
    if start and end and start > end:
        raise HTTPException(422, "시작일은 종료일보다 늦을 수 없습니다")
    return await _events(symbol, start, end)


@router.get("/overseas/history/{symbol}")
async def overseas_history(symbol: str, request: Request, start: date | None = None, end: date | None = None):
    """해외주식 타임머신에서 고를 수 있는 과거 일봉 (오래된 날짜부터)"""
    if start and end and start > end:
        raise HTTPException(422, "시작일은 종료일보다 늦을 수 없습니다")
    meta = await overseas_master.get(symbol)
    if meta is None:
        raise HTTPException(404, "해외 종목을 찾을 수 없습니다")
    try:
        bars = await _overseas_bars(request, symbol, meta["exchange"])
    except Exception as exc:
        raise HTTPException(502, "해외 과거 시세를 불러오지 못했습니다") from exc
    if start:
        bars = [b for b in bars if b["date"] >= start.isoformat()]
    if end:
        bars = [b for b in bars if b["date"] <= end.isoformat()]
    return bars


@router.get("/overseas/history/{symbol}/events")
async def overseas_history_events(symbol: str, start: date | None = None, end: date | None = None):
    """SEC 공식 공시와 해외기업 주요 뉴스를 기간순으로 반환한다."""
    if start and end and start > end:
        raise HTTPException(422, "시작일은 종료일보다 늦을 수 없습니다")
    meta = await overseas_master.get(symbol)
    if meta is None:
        raise HTTPException(404, "해외 종목을 찾을 수 없습니다")
    return await _overseas_events(symbol, meta["name"] or meta["english_name"], start, end)


@router.get("/history/events/{rcept_no}/preview")
async def disclosure_preview(rcept_no: str):
    """공시 이미지 미리보기 생성에 사용할 원문 텍스트 일부를 반환한다."""
    if len(rcept_no) != 14 or not rcept_no.isdigit():
        raise HTTPException(422, "올바른 공시 접수번호가 아닙니다")
    try:
        return await fetch_disclosure_preview(rcept_no)
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(502, str(exc)) from exc


@router.get("/history/{symbol}")
async def history(symbol: str, request: Request, s: SessionDep, start: date | None = None, end: date | None = None):
    if start and end and start > end:
        raise HTTPException(422, "시작일은 종료일보다 늦을 수 없습니다")
    await _refresh_history(request, s, symbol, start or SEED_START, end or date.today())
    return load_bars(s, symbol, start, end)


# ---------- 자동 백테스트 (#21) ----------
class BacktestIn(BaseModel):
    symbol: str
    start: date
    end: date | None = None
    market: Literal["domestic", "overseas"] = "domestic"
    buy_conditions: list[Condition] = Field(min_length=1, max_length=10)
    sell_conditions: list[Condition] = Field(default_factory=list, max_length=10)
    initial_cash: float = Field(default=10_000_000, gt=0)
    position_pct: float = Field(default=100, gt=0, le=100)
    fee_pct: float | None = Field(default=None, ge=0, le=5)
    take_profit_pct: float | None = Field(default=None, gt=0)
    stop_loss_pct: float | None = Field(default=None, gt=0)


@router.get("/backtest/presets")
def backtest_presets():
    return PRESETS


@router.post("/backtest")
async def backtest(body: BacktestIn, request: Request, s: SessionDep):
    if body.market == "overseas":
        meta = await overseas_master.get(body.symbol)
        if meta is None:
            raise HTTPException(404, "해외 종목을 찾을 수 없습니다")
        try:
            bars = await _overseas_bars(request, body.symbol, meta["exchange"])
        except Exception as exc:
            raise HTTPException(502, "해외 과거 시세를 불러오지 못했습니다") from exc
        name = meta["name"]
        source = "kis_overseas_daily"
    else:
        await _refresh_history(request, s, body.symbol, SEED_START, body.end or date.today())
        bars = _bars_or_404(s, body.symbol)
        name = await _name(request, body.symbol)
        source = bars[-1]["source"]
    if body.end:
        bars = [b for b in bars if b["date"] <= body.end.isoformat()]
    start_index = next((i for i, b in enumerate(bars) if b["date"] >= body.start.isoformat()), None)
    if start_index is None or len(bars) - start_index < 5:
        raise HTTPException(422, "백테스트 기간이 너무 짧습니다 (최소 5거래일)")
    if not body.sell_conditions and body.take_profit_pct is None and body.stop_loss_pct is None:
        raise HTTPException(422, "매도 조건 또는 익절·손절 중 하나는 필요합니다")

    dump = body.model_dump(mode="json")
    result = run_backtest(
        bars,
        dump["buy_conditions"],
        dump["sell_conditions"],
        start_index=start_index,
        initial_cash=body.initial_cash,
        position_pct=body.position_pct,
        fee_pct=body.fee_pct if body.fee_pct is not None else (0.25 if body.market == "overseas" else 0.015),
        take_profit_pct=body.take_profit_pct,
        stop_loss_pct=body.stop_loss_pct,
    )
    series = chart_series([b["close"] for b in bars])
    result["chart"] = [
        {
            "date": b["date"],
            "open": b["open"],
            "high": b["high"],
            "low": b["low"],
            "close": b["close"],
            "volume": b["volume"],
            **{k: clean(v[i]) for k, v in series.items()},
        }
        for i, b in enumerate(bars)
        if i >= start_index
    ]
    result.update(
        symbol=body.symbol,
        name=name,
        source=source,
        currency="USD" if body.market == "overseas" else "KRW",
    )
    return result


# ---------- 직접 매매 세션 (#20 재생, #22 직접 매매) ----------
async def _load(request: Request, sid: str, user: dict) -> dict:
    raw = await request.app.state.redis.get(f"tm:{sid}")
    st = json.loads(raw) if raw else None
    if not st or st.get("user_id") != user["id"]:  # 남의 세션은 없는 것처럼
        raise HTTPException(404, "세션이 없거나 만료되었습니다")
    return st


async def _save(request: Request, st: dict) -> None:
    await request.app.state.redis.set(f"tm:{st['id']}", json.dumps(st, ensure_ascii=False), ex=TTL)


async def _anomaly_marks(chart: list[dict]) -> list[dict]:
    """ai 컨테이너(/detect)로 화면 구간의 이상거래 날짜 표시. 실패하면 빈 목록."""
    body = {
        "bars": [{"timestamp": c["date"], "price": c["close"], "volume": c["volume"]} for c in chart],
        "price_change_pct": 5.0,
        "volume_ratio": 3.0,
    }
    try:
        async with httpx.AsyncClient(timeout=2) as client:
            r = await client.post(f"{settings.ai_service_url}/detect", json=body)
            r.raise_for_status()
            return r.json()["anomalies"]
    except (httpx.HTTPError, KeyError, ValueError):
        return []


async def _view(st: dict, bars: list[dict]) -> dict:
    v = tm.view(st, bars)
    v["anomalies"] = await _anomaly_marks(v["chart"])
    start = date.fromisoformat(v["chart"][0]["date"])
    end = date.fromisoformat(v["date"])
    v["events"] = (
        await _overseas_events(st["symbol"], st["name"], start, end)
        if st.get("market") == "overseas"
        else await _events(
            st["symbol"],
            start,
            end,
        )
    )
    return v


class SessionIn(BaseModel):
    symbol: str
    start_date: date
    initial_cash: float = Field(default=10_000_000, gt=0)
    market: Literal["domestic", "overseas"] = "domestic"


class StepIn(BaseModel):
    days: int = Field(default=1, ge=1, le=60)


class OrderIn(BaseModel):
    side: Literal["buy", "sell"]
    quantity: int = Field(ge=1)


@router.post("/timemachine/sessions", status_code=201)
async def create_session(body: SessionIn, request: Request, s: SessionDep, user: CurrentUser):
    if body.market == "overseas":
        meta = await overseas_master.get(body.symbol)
        if meta is None:
            raise HTTPException(404, "해외 종목을 찾을 수 없습니다")
        try:
            bars = await _overseas_bars(request, body.symbol, meta["exchange"])
        except Exception as exc:
            raise HTTPException(502, "해외 과거 시세를 불러오지 못했습니다") from exc
        if not bars:
            raise HTTPException(404, "해외 과거 시세가 없습니다")
        name = meta["name"]
    else:
        await _refresh_history(request, s, body.symbol, SEED_START, date.today())
        bars = _bars_or_404(s, body.symbol)
        name = await _name(request, body.symbol)
    try:
        st = tm.create(
            bars,
            body.symbol,
            name,
            body.start_date.isoformat(),
            body.initial_cash,
            fee_pct=0.25 if body.market == "overseas" else tm.FEE_PCT,
            currency="USD" if body.market == "overseas" else "KRW",
        )
    except tm.SessionError as e:
        raise HTTPException(422, str(e)) from e
    st["user_id"] = user["id"]
    st["market"] = body.market
    if body.market == "overseas":
        st["bars"] = bars
    await _save(request, st)
    return await _view(st, bars)


def _session_bars(s: SessionDep, st: dict) -> list[dict]:
    return st.get("bars") if st.get("market") == "overseas" else _bars_or_404(s, st["symbol"])


@router.get("/timemachine/sessions/{sid}")
async def get_session_view(sid: str, request: Request, s: SessionDep, user: CurrentUser):
    st = await _load(request, sid, user)
    return await _view(st, _session_bars(s, st))


@router.post("/timemachine/sessions/{sid}/step")
async def step_session(sid: str, body: StepIn, request: Request, s: SessionDep, user: CurrentUser):
    st = await _load(request, sid, user)
    bars = _session_bars(s, st)
    try:
        tm.step(st, bars, body.days)
    except tm.SessionError as e:
        raise HTTPException(409, str(e)) from e
    await _save(request, st)
    return await _view(st, bars)


@router.post("/timemachine/sessions/{sid}/order")
async def order_session(sid: str, body: OrderIn, request: Request, s: SessionDep, user: CurrentUser):
    st = await _load(request, sid, user)
    bars = _session_bars(s, st)
    try:
        tm.order(st, bars, body.side, body.quantity)
    except tm.SessionError as e:
        raise HTTPException(422, str(e)) from e
    await _save(request, st)
    return await _view(st, bars)


@router.post("/timemachine/sessions/{sid}/finish")
async def finish_session(sid: str, request: Request, s: SessionDep, user: CurrentUser):
    st = await _load(request, sid, user)
    bars = _session_bars(s, st)
    result = tm.finish(st, bars)
    await _save(request, st)
    result["review"] = await _review(st, bars)  # 거래 복기 리포트 (GET .../review 와 같은 내용)
    return result


# ---------- 거래 복기 리포트 ----------
async def _review(st: dict, bars: list[dict], cfg: ReviewConfig | None = None) -> dict:
    """세션의 매매 기록을 그 시점까지의 일봉·공시로 분석한다 (미래 시세는 쓰지 않음)"""
    start = bars[st["start_index"]]["date"]
    end = bars[st["cursor"]]["date"]
    event_start = date.fromisoformat(start) - timedelta(days=7)
    event_end = date.fromisoformat(end)
    events = (
        await _overseas_events(st["symbol"], st["name"], event_start, event_end)
        if st.get("market") == "overseas"
        else await _events(st["symbol"], event_start, event_end)
    )
    result = review(st["trades"], bars, events, st["initial_cash"], end_date=end, cfg=cfg)
    result.update(session_id=st["id"], symbol=st["symbol"], name=st["name"], period={"start": start, "end": end})
    return result


@router.get("/timemachine/sessions/{sid}/review")
async def review_session(
    sid: str,
    request: Request,
    s: SessionDep,
    user: CurrentUser,
    stop_loss_pct: Annotated[float, Query(gt=0, le=50)] = 7.0,
    concentration_pct: Annotated[float, Query(gt=0, le=100)] = 50.0,
):
    """거래 복기 리포트: 추격 매수, 손절 기준 미준수, 뉴스 영향 매수, 자금 과도 집중

    진행 중인 세션도 지금 날짜까지의 매매로 분석한다. 손절선·집중 기준은 쿼리로 바꿀 수 있다.
    """
    st = await _load(request, sid, user)
    bars = _session_bars(s, st)
    cfg = ReviewConfig(stop_loss_pct=stop_loss_pct, concentration_pct=concentration_pct)
    return await _review(st, bars, cfg)
