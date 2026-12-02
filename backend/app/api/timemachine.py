"""타임머신 트레이딩 API (과거 시세, 자동 백테스트, 직접 매매 세션)"""

import json
from datetime import date, timedelta
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import CurrentUser
from app.backtest.engine import run_backtest
from app.backtest.presets import CATEGORIES, PRESETS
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
from app.timemachine.models import TimeTrip
from app.timemachine.review import ReviewConfig, review_portfolio

router = APIRouter(tags=["time-machine"])
SessionDep = Annotated[Session, Depends(get_session)]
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
    """전략 라이브러리: 조건과 초보자용 설명(이렇게 설정돼요, 잘 맞는 장세, 약점, 권장 익절·손절)"""
    return [{**p, "category_label": CATEGORIES[p["category"]]} for p in PRESETS]


async def _backtest_bars(request: Request, s: Session, market: str, symbol: str, end: date | None) -> tuple:
    """백테스트용 일봉, 종목 이름, 출처"""
    if market == "overseas":
        meta = await overseas_master.get(symbol)
        if meta is None:
            raise HTTPException(404, "해외 종목을 찾을 수 없습니다")
        try:
            bars = await _overseas_bars(request, symbol, meta["exchange"])
        except Exception as exc:
            raise HTTPException(502, "해외 과거 시세를 불러오지 못했습니다") from exc
        name, source = meta["name"], "kis_overseas_daily"
    else:
        await _refresh_history(request, s, symbol, SEED_START, end or date.today())
        bars = _bars_or_404(s, symbol)
        name, source = await _name(request, symbol), bars[-1]["source"]
    if end:
        bars = [b for b in bars if b["date"] <= end.isoformat()]
    return bars, name, source


def _start_index(bars: list[dict], start: date) -> int:
    start_index = next((i for i, b in enumerate(bars) if b["date"] >= start.isoformat()), None)
    if start_index is None or len(bars) - start_index < 5:
        raise HTTPException(422, "백테스트 기간이 너무 짧습니다 (최소 5거래일)")
    return start_index


def _fee(market: str, fee_pct: float | None) -> float:
    return fee_pct if fee_pct is not None else (0.25 if market == "overseas" else 0.015)


@router.post("/backtest")
async def backtest(body: BacktestIn, request: Request, s: SessionDep):
    bars, name, source = await _backtest_bars(request, s, body.market, body.symbol, body.end)
    start_index = _start_index(bars, body.start)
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
        fee_pct=_fee(body.market, body.fee_pct),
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


class CompareIn(BaseModel):
    symbol: str
    start: date
    end: date | None = None
    market: Literal["domestic", "overseas"] = "domestic"
    initial_cash: float = Field(default=10_000_000, gt=0)
    use_defaults: bool = True  # 전략마다 권장 익절·손절을 함께 적용


@router.post("/backtest/compare")
async def backtest_compare(body: CompareIn, request: Request, s: SessionDep):
    """같은 종목·기간에 전략 라이브러리 전체를 돌려 수익률 순으로 비교한다"""
    bars, name, source = await _backtest_bars(request, s, body.market, body.symbol, body.end)
    start_index = _start_index(bars, body.start)
    rows = []
    buy_and_hold = None
    for p in PRESETS:
        d = p.get("defaults", {}) if body.use_defaults else {}
        r = run_backtest(
            bars,
            p["buy_conditions"],
            p["sell_conditions"],
            start_index=start_index,
            initial_cash=body.initial_cash,
            position_pct=d.get("position_pct") or 100,
            fee_pct=_fee(body.market, None),
            take_profit_pct=d.get("take_profit_pct"),
            stop_loss_pct=d.get("stop_loss_pct"),
        )
        m = r["metrics"]
        buy_and_hold = m["buy_and_hold_pct"]
        rows.append(
            {
                "id": p["id"],
                "name": p["name"],
                "category": p["category"],
                "category_label": CATEGORIES[p["category"]],
                "return_pct": m["total_return_pct"],
                "max_drawdown_pct": m["max_drawdown_pct"],
                "trades": m["trades"],
                "win_rate_pct": m["win_rate_pct"],
                "final_equity": m["final_equity"],
                "beat_hold_pct": round(m["total_return_pct"] - m["buy_and_hold_pct"], 2),
                "equity": [e["equity"] for e in r["equity"]],
            }
        )
    rows.sort(key=lambda x: x["return_pct"], reverse=True)
    return {
        "symbol": body.symbol,
        "name": name,
        "source": source,
        "currency": "USD" if body.market == "overseas" else "KRW",
        "period": {"start": bars[start_index]["date"], "end": bars[-1]["date"], "days": len(bars) - start_index},
        "buy_and_hold_pct": buy_and_hold,
        "rows": rows,
    }


# ---------- 직접 매매 세션 (#20 재생, #22 직접 매매, 여러 종목) ----------
OVERSEAS_BARS_TTL = 6 * 3600
MARKET_LIMIT = 60  # 그날 시장 목록에 보여 줄 최대 종목 수


def _trip(s: Session, sid: str, user: dict) -> TimeTrip:
    row = s.get(TimeTrip, sid)
    if row is None or row.user_id != user["id"]:  # 남의 여행은 없는 것처럼
        raise HTTPException(404, "여행 기록이 없어요")
    return row


async def _load(s: Session, sid: str, user: dict) -> dict:
    st = dict(_trip(s, sid, user).state)
    if "positions" not in st:  # 여러 종목 이전에 만든 세션
        raise HTTPException(404, "예전 형식의 여행이에요. 새로 출발해 주세요")
    return st


def _traded_symbols(st: dict) -> int:
    return len({t.get("symbol") for t in st["trades"]})


async def _save(s: Session, st: dict, result: dict | None = None) -> None:
    """여행 상태 저장 + 기록장 요약 갱신"""
    row = s.get(TimeTrip, st["id"])
    last = st["equity"][-1]
    summary = {
        "status": "finished" if st["finished"] else "active",
        "trip_date": last["date"],
        "equity": float(last["equity"]),
        "return_pct": round((last["equity"] / st["initial_cash"] - 1) * 100, 2),
        "trades": len(st["trades"]),
        "symbols": _traded_symbols(st),
        "state": json.loads(json.dumps(st)),  # 새 객체로 넣어야 JSON 컬럼 변경이 반영된다
    }
    if row is None:
        row = TimeTrip(
            id=st["id"], user_id=st["user_id"], market=st.get("market", "domestic"),
            start_date=st["equity"][0]["date"], initial_cash=st["initial_cash"], **summary,
        )
        s.add(row)
    else:
        for k, v in summary.items():
            setattr(row, k, v)
    if result is not None:
        row.result = json.loads(json.dumps(result))
    s.commit()


async def _overseas_cached(request: Request, symbol: str) -> list[dict]:
    """해외 일봉은 한국투자 조회가 느려서 종목별로 Redis에 잠시 저장해 세션끼리 같이 쓴다"""
    r = request.app.state.redis
    key = f"tm:obars:{symbol}"
    raw = await r.get(key)
    if raw:
        return json.loads(raw)
    meta = await overseas_master.get(symbol)
    if meta is None:
        raise HTTPException(404, "해외 종목을 찾을 수 없습니다")
    try:
        bars = await _overseas_bars(request, symbol, meta["exchange"])
    except Exception as exc:
        raise HTTPException(502, "해외 과거 시세를 불러오지 못했습니다") from exc
    if not bars:
        raise HTTPException(404, "해외 과거 시세가 없습니다")
    await r.set(key, json.dumps(bars), ex=OVERSEAS_BARS_TTL)
    return bars


async def _symbol_bars(request: Request, s: Session, st: dict, symbol: str) -> list[dict]:
    if st.get("market") == "overseas":
        return await _overseas_cached(request, symbol)
    return _bars_or_404(s, symbol)


async def _book(request: Request, s: Session, st: dict, extra: tuple[str, ...] = ()) -> dict[str, list[dict]]:
    return {sym: await _symbol_bars(request, s, st, sym) for sym in tm.symbols_needed(st, extra)}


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


async def _symbol_events(st: dict, symbol: str, start: date, end: date) -> list[dict]:
    if st.get("market") == "overseas":
        return await _overseas_events(symbol, st["names"].get(symbol, symbol), start, end)
    return await _events(symbol, start, end)


async def _view(st: dict, book: dict) -> dict:
    try:
        v = tm.view(st, book)
    except tm.SessionError as e:
        raise HTTPException(422, str(e)) from e
    v["market"] = st.get("market", "domestic")
    v["anomalies"] = await _anomaly_marks(v["chart"])
    start = date.fromisoformat(v["chart"][0]["date"])
    v["events"] = await _symbol_events(st, st["symbol"], start, date.fromisoformat(v["date"]))
    return v


# 종목을 고르지 않고 출발하면 이 종목의 거래일을 달력으로 쓰고 처음 화면에 보여 준다
CALENDAR_SYMBOL = {"domestic": "005930", "overseas": "AAPL"}


class SessionIn(BaseModel):
    symbol: str | None = None  # 비우면 시장 대표 종목(CALENDAR_SYMBOL)
    start_date: date
    initial_cash: float = Field(default=10_000_000, gt=0)
    market: Literal["domestic", "overseas"] = "domestic"


class StepIn(BaseModel):
    days: int = Field(default=1, ge=1, le=60)
    to_date: date | None = None  # 달력에서 고른 날짜까지 한 번에 이동 (주면 days는 무시)


class OrderIn(BaseModel):
    side: Literal["buy", "sell"]
    quantity: int = Field(ge=1)
    symbol: str | None = None  # 비우면 지금 보는 종목


class FocusIn(BaseModel):
    symbol: str = Field(min_length=1, max_length=20)


@router.post("/timemachine/sessions", status_code=201)
async def create_session(body: SessionIn, request: Request, s: SessionDep, user: CurrentUser):
    body.symbol = (body.symbol or CALENDAR_SYMBOL[body.market]).strip().upper()
    if body.market == "overseas":
        bars = await _overseas_cached(request, body.symbol)
        meta = await overseas_master.get(body.symbol)
        name = meta["name"] or meta.get("english_name") or body.symbol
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
    st["loaded"] = [body.symbol]  # 이 세션에서 실제 일봉을 한 번 받아 둔 종목
    await _save(s, st)
    return await _view(st, {body.symbol: bars})


@router.get("/timemachine/sessions/{sid}")
async def get_session_view(sid: str, request: Request, s: SessionDep, user: CurrentUser):
    st = await _load(s, sid, user)
    return await _view(st, await _book(request, s, st))


@router.post("/timemachine/sessions/{sid}/focus")
async def focus_session(sid: str, body: FocusIn, request: Request, s: SessionDep, user: CurrentUser):
    """다른 종목 보기: 그 종목의 그날까지 일봉을 불러와 차트·주문 대상을 바꾼다"""
    st = await _load(s, sid, user)
    symbol = body.symbol.strip().upper()
    if st.get("market") == "overseas":
        meta = await overseas_master.get(symbol)
        if meta is None:
            raise HTTPException(404, "해외 종목을 찾을 수 없습니다")
        name = meta["name"] or meta.get("english_name") or symbol
    else:
        if not await _stock(request, symbol) and symbol not in DEFAULT_SYMBOLS:
            raise HTTPException(404, "없는 종목이에요")
        if symbol not in st.get("loaded", []):
            await _refresh_history(request, s, symbol, SEED_START, date.today())
            st.setdefault("loaded", []).append(symbol)
        name = await _name(request, symbol)
    book = await _book(request, s, st, (symbol,))
    try:
        tm.focus(st, book, symbol, name)
    except tm.SessionError as e:
        raise HTTPException(422, str(e)) from e
    await _save(s, st)
    return await _view(st, book)


@router.delete("/timemachine/sessions/{sid}/watch/{symbol}")
async def unwatch_session(sid: str, symbol: str, request: Request, s: SessionDep, user: CurrentUser):
    st = await _load(s, sid, user)
    try:
        tm.unwatch(st, symbol)
    except tm.SessionError as e:
        raise HTTPException(422, str(e)) from e
    await _save(s, st)
    return await _view(st, await _book(request, s, st))


@router.post("/timemachine/sessions/{sid}/step")
async def step_session(sid: str, body: StepIn, request: Request, s: SessionDep, user: CurrentUser):
    st = await _load(s, sid, user)
    book = await _book(request, s, st)
    try:
        tm.step(st, book, body.days, body.to_date.isoformat() if body.to_date else None)
    except tm.SessionError as e:
        raise HTTPException(409, str(e)) from e
    await _save(s, st)
    return await _view(st, book)


@router.post("/timemachine/sessions/{sid}/order")
async def order_session(sid: str, body: OrderIn, request: Request, s: SessionDep, user: CurrentUser):
    st = await _load(s, sid, user)
    symbol = body.symbol or st["symbol"]
    if symbol != st["symbol"] and symbol not in st["positions"] and symbol not in st["watch"]:
        raise HTTPException(422, "먼저 종목을 골라 차트를 열어 주세요")
    book = await _book(request, s, st, (symbol,))
    try:
        tm.order(st, book, body.side, body.quantity, symbol)
    except tm.SessionError as e:
        raise HTTPException(422, str(e)) from e
    await _save(s, st)
    return await _view(st, book)


def _market_row(symbol: str, name: str, bars: list[dict], day: str, held: dict) -> dict | None:
    """그날(day) 기준 한 종목 요약: 종가, 전일 대비, 5거래일 수익률, 거래량(20일 평균 대비)"""
    i = tm.bar_index(bars, day)
    if i is None:
        return None
    b = bars[i]
    prev = bars[i - 1]["close"] if i > 0 else None
    week = bars[i - 5]["close"] if i >= 5 else None
    vols = [x["volume"] for x in bars[max(0, i - 20) : i] if x["volume"]]
    avg_vol = sum(vols) / len(vols) if vols else None
    return {
        "symbol": symbol,
        "name": name,
        "price": b["close"],
        "change_pct": round((b["close"] / prev - 1) * 100, 2) if prev else None,
        "return_5d_pct": round((b["close"] / week - 1) * 100, 2) if week else None,
        "volume": b["volume"],
        "volume_ratio": round(b["volume"] / avg_vol, 2) if avg_vol else None,
        "traded": b["date"] == day,
        "held": symbol in held,
        "source": b.get("source"),
    }


@router.get("/timemachine/sessions/{sid}/market")
async def session_market(sid: str, request: Request, s: SessionDep, user: CurrentUser):
    """그날의 시장: 담은 종목·보유 종목·과거 시세가 있는 종목을 그날 기준으로 요약 (미래 없음)"""
    st = await _load(s, sid, user)
    cal = await _symbol_bars(request, s, st, st["calendar"])
    day = cal[st["cursor"]]["date"]
    held = st["positions"]
    symbols = list(dict.fromkeys([*st["watch"], *held]))
    if st.get("market") != "overseas":
        symbols += [sym for sym in DEFAULT_SYMBOLS if sym not in symbols]
        symbols += [r["symbol"] for r in symbols_summary(s) if r["symbol"] not in symbols]
    rows = []
    since = date.fromisoformat(day) - timedelta(days=45)
    for sym in symbols[:MARKET_LIMIT]:
        if st.get("market") == "overseas":
            bars = await _overseas_cached(request, sym)
        else:
            bars = load_bars(s, sym, since, date.fromisoformat(day))
        name = st["names"].get(sym) or (await _name(request, sym) if st.get("market") != "overseas" else sym)
        row = _market_row(sym, name, bars, day, held)
        if row:
            row["watched"] = sym in st["watch"]
            rows.append(row)
    return {"date": day, "rows": rows}


@router.post("/timemachine/sessions/{sid}/finish")
async def finish_session(sid: str, request: Request, s: SessionDep, user: CurrentUser):
    row = _trip(s, sid, user)
    if row.status == "finished" and row.result:
        return row.result  # 이미 끝낸 여행은 저장된 결과
    st = await _load(s, sid, user)
    book = await _book(request, s, st)
    result = tm.finish(st, book)
    result["review"] = await _review(request, s, st)  # 거래 복기 리포트 (GET .../review 와 같은 내용)
    await _save(s, st, result)
    return result


# ---------- 여행 기록장 ----------
def _trip_summary(row: TimeTrip) -> dict:
    st = row.state
    return {
        "id": row.id,
        "market": row.market,
        "status": row.status,
        "start_date": row.start_date,
        "current_date": row.trip_date,
        "days_passed": st.get("cursor", 0) - st.get("start_index", 0),
        "initial_cash": row.initial_cash,
        "equity": row.equity,
        "return_pct": row.return_pct,
        "trades": row.trades,
        "symbols": row.symbols,
        "names": list(dict.fromkeys(t.get("name") or t.get("symbol") for t in st.get("trades", [])))[:4],
        "currency": st.get("currency", "KRW"),
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


@router.get("/timemachine/sessions")
def list_sessions(s: SessionDep, user: CurrentUser, market: Literal["domestic", "overseas"] | None = None):
    """내 여행 기록 (최근에 움직인 것부터). 진행 중인 여행은 이어 할 수 있다"""
    q = select(TimeTrip).where(TimeTrip.user_id == user["id"])
    if market:
        q = q.where(TimeTrip.market == market)
    return [_trip_summary(r) for r in s.scalars(q.order_by(TimeTrip.updated_at.desc()).limit(50))]


@router.get("/timemachine/sessions/{sid}/result")
def session_result(sid: str, s: SessionDep, user: CurrentUser):
    row = _trip(s, sid, user)
    if row.status != "finished" or not row.result:
        raise HTTPException(409, "아직 끝나지 않은 여행이에요")
    return row.result


@router.delete("/timemachine/sessions/{sid}", status_code=204)
def delete_session(sid: str, s: SessionDep, user: CurrentUser):
    s.delete(_trip(s, sid, user))
    s.commit()


# ---------- 거래 복기 리포트 ----------
async def _review(request: Request, s: Session, st: dict, cfg: ReviewConfig | None = None) -> dict:
    """세션의 매매 기록을 그 시점까지의 일봉·공시로 분석한다 (미래 시세는 쓰지 않음)"""
    cal = await _symbol_bars(request, s, st, st["calendar"])
    start = cal[st["start_index"]]["date"]
    end = cal[st["cursor"]]["date"]
    event_start = date.fromisoformat(start) - timedelta(days=7)
    event_end = date.fromisoformat(end)
    traded = list(dict.fromkeys(t["symbol"] for t in st["trades"]))
    book = {sym: await _symbol_bars(request, s, st, sym) for sym in traded}
    events = {sym: await _symbol_events(st, sym, event_start, event_end) for sym in traded}
    result = review_portfolio(
        st["trades"], book, events, st["initial_cash"], end_date=end, cfg=cfg, names=st["names"]
    )
    result.update(
        session_id=st["id"],
        symbol=st["calendar"],
        name=st["names"].get(st["calendar"], st["calendar"]),
        period={"start": start, "end": end},
        charts={sym: tm.chart_range(book[sym], start, end) for sym in traded},
        events={sym: [e for e in events[sym] if e["date"] >= start] for sym in traded},
    )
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
    여러 종목을 매매했으면 종목별로 분석하고, 지적 사항마다 종목(symbol·name)을 붙인다.
    """
    st = await _load(s, sid, user)
    cfg = ReviewConfig(stop_loss_pct=stop_loss_pct, concentration_pct=concentration_pct)
    return await _review(request, s, st, cfg)
