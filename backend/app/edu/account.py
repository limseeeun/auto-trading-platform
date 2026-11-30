"""교육용 가상계좌: 회원가입하면 1,000만 원으로 자동 개설 (예전 가입자는 처음 사용할 때 개설)

- 직접 주문: 시장가는 지금 재생 가격으로 바로 체결. 지정가는 지금 가격으로 바로 살 수 있으면(매수가 ≥ 현재가,
  매도가 ≤ 현재가) 현재가로 체결하고, 아니면 미체결로 걸어 두었다가 재생 분봉이 그 가격에 닿으면 지정가로 체결
- 미체결 매수는 주문 금액+수수료만큼 현금을, 미체결 매도는 그 수량만큼 보유 주식을 묶어 둔다 (다른 주문에 못 씀)
- 자동매매 주문(모의 전략): strategy/broker.py 의 PaperBroker가 전략이 본 시세로 같은 계좌에 체결
- 현금이 부족하거나 보유 수량이 부족하면 주문 거부
- 수수료 0.015% (매수·매도 각각), 매도 시 실현손익 기록
- 초기화하면 처음 상태로 (거래 기록과 자동매매 모의 주문 내역 삭제, 전략·키움 실주문은 그대로)
- 거래 기록에 직접 주문 / 자동매매(전략 이름) 구분, 전략별 통계 (거래 수·실현손익·승률)
"""

import math
from datetime import date, datetime, time, timedelta, timezone

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.edu import orderbook
from app.edu.models import EduAccount, EduOpenOrder, EduPortfolioSnapshot, EduPosition, EduTrade, EduWatch
from app.market import limits as price_limits
from app.strategy.models import Order, Strategy

INITIAL_CASH = 10_000_000
FEE_PCT = 0.015


class OrderRejected(ValueError):
    """주문 거부. code가 있으면 화면이 구분할 수 있는 에러 (app.core.errors.ApiError로 내려 준다)"""

    def __init__(self, message: str, code: str | None = None, **data):
        super().__init__(message)
        self.code = code
        self.data = data


def won(amount: float) -> int:
    """원 단위 정수로 반올림 (0.5는 올림). 파이썬 round()는 0.5를 짝수 쪽으로 보내서 쓰지 않는다"""
    return math.floor(amount + 0.5)


def fee_of(amount: float) -> int:
    """거래 금액의 수수료 (원 단위)"""
    return won(amount * FEE_PCT / 100)


def realized_pnl(avg_price: float, price: int, quantity: int, sell_fee: int) -> int:
    """매도 실현손익 = 매도 금액 − 매도 수수료 − (매입 금액 + 매수 수수료)

    평균 단가에는 수수료가 들어 있지 않으므로, 판 수량만큼의 매수 수수료를 평균 단가 기준으로 계산해 뺀다.
    (매수할 때마다 원 단위로 반올림한 실제 수수료와는 1원 안팎 차이가 날 수 있다)
    """
    buy_fee = avg_price * quantity * FEE_PCT / 100
    return won((price - avg_price) * quantity - sell_fee - buy_fee)


def get_or_create(s: Session, user_id: int) -> EduAccount:
    acc = s.get(EduAccount, user_id)
    if not acc:
        acc = EduAccount(user_id=user_id, initial_cash=INITIAL_CASH, cash=INITIAL_CASH)
        s.add(acc)
        s.commit()
    return acc


def buy_cost(price: int, quantity: int) -> int:
    return price * quantity + fee_of(price * quantity)


def open_orders(s: Session, user_id: int, symbol: str | None = None) -> list[EduOpenOrder]:
    q = select(EduOpenOrder).where(EduOpenOrder.user_id == user_id)
    if symbol:
        q = q.where(EduOpenOrder.symbol == symbol)
    return list(s.scalars(q.order_by(EduOpenOrder.id)))


def reserved_cash(s: Session, user_id: int) -> int:
    return sum(buy_cost(o.price, o.quantity) for o in open_orders(s, user_id) if o.side == "buy")


def reserved_qty(s: Session, user_id: int, symbol: str) -> int:
    return sum(o.quantity for o in open_orders(s, user_id, symbol) if o.side == "sell")


def place_order(
    s: Session,
    user_id: int,
    symbol: str,
    side: str,
    quantity: int,
    price: float,
    strategy_id: int | None = None,
    commit: bool = True,
) -> EduTrade:
    """시장가 주문. 거부할 때는 계좌를 바꾸기 전에 OrderRejected를 올린다.

    strategy_id: 자동매매 주문이면 전략 ID (직접 주문은 None)
    commit=False: 호출한 쪽이 다른 기록(주문 내역 등)과 함께 한 번에 커밋할 때
    """
    if quantity <= 0:
        raise OrderRejected("수량은 1주 이상이어야 해요")
    price = won(price)  # 시세가 소수로 들어와도 체결가는 원 단위
    if price <= 0:
        raise OrderRejected("현재가를 알 수 없어요. 잠시 후 다시 시도해 주세요")
    acc = get_or_create(s, user_id)
    pos = s.scalar(select(EduPosition).where(EduPosition.user_id == user_id, EduPosition.symbol == symbol))
    fee = fee_of(price * quantity)
    pnl = None

    if side == "buy":
        cost = price * quantity + fee
        free = acc.cash - reserved_cash(s, user_id)
        if cost > free:
            can = max(int(free // (price * (1 + FEE_PCT / 100))), 0)
            raise OrderRejected(f"현금이 부족해요. 지금은 최대 {can}주까지 살 수 있어요{_reserve_note(s, user_id)}")
        acc.cash -= cost
        if pos:
            pos.avg_price = (pos.avg_price * pos.quantity + price * quantity) / (pos.quantity + quantity)
            pos.quantity += quantity
        else:
            s.add(EduPosition(user_id=user_id, symbol=symbol, quantity=quantity, avg_price=price))
    elif side == "sell":
        held = pos.quantity if pos else 0
        locked = reserved_qty(s, user_id, symbol)
        if quantity > held - locked:
            if locked:
                note = f" (미체결 매도 {locked}주 제외)"
                raise OrderRejected(f"보유 수량이 부족해요. 지금 {held - locked}주 팔 수 있어요{note}")
            raise OrderRejected(f"보유 수량이 부족해요. 지금 {held}주 가지고 있어요")
        acc.cash += price * quantity - fee
        pnl = realized_pnl(pos.avg_price, price, quantity, fee)
        pos.quantity -= quantity
        if pos.quantity == 0:
            s.delete(pos)
    else:
        raise OrderRejected("side는 buy 또는 sell")

    trade = EduTrade(
        user_id=user_id,
        symbol=symbol,
        side=side,
        quantity=quantity,
        price=price,
        fee=fee,
        realized_pnl=pnl,
        strategy_id=strategy_id,
    )
    s.add(trade)
    if commit:
        s.commit()
    else:
        s.flush()  # trade.id를 바로 쓸 수 있게
    return trade


def _reserve_note(s: Session, user_id: int) -> str:
    return " (미체결 매수 주문에 묶인 현금은 제외)" if reserved_cash(s, user_id) else ""


def _limit_price(limit: float, tick: int | None, limits: tuple[int, int] | None) -> int:
    """지정가 검사 (호가 단위, 상한가·하한가) → 원 단위 정수"""
    if not orderbook.is_valid_price(limit, tick):
        unit = tick or (orderbook.tick_size(limit) if limit > 0 else 1)
        raise OrderRejected(f"주문 가격은 호가 단위({unit:,}원)에 맞춰야 해요")
    limit = int(limit)  # 호가 단위 검사를 통과했으니 정수
    if bad := price_limits.violation(limit, limits):
        code, message, data = bad
        raise OrderRejected(message, code, **data)
    return limit


def _marketable(side: str, limit: int, market_price: float) -> bool:
    """더 좋은 가격에 바로 살·팔 수 있으면 지금 가격으로 체결 (실제 거래소와 같은 방식)"""
    return market_price > 0 and (limit >= market_price if side == "buy" else limit <= market_price)


def _check_free(
    s: Session, user_id: int, symbol: str, side: str, quantity: int, limit: int, exclude: EduOpenOrder | None = None
) -> None:
    """미체결로 걸 수 있는지 (주문 가능 현금·수량). exclude: 정정 중인 주문 (그 주문이 묶은 몫은 풀어서 계산)"""
    get_or_create(s, user_id)
    if side == "buy":
        mine = buy_cost(exclude.price, exclude.quantity) if exclude else 0
        free = s.get(EduAccount, user_id).cash - reserved_cash(s, user_id) + mine
        if buy_cost(limit, quantity) > free:
            can = max(int(free // (limit * (1 + FEE_PCT / 100))), 0)
            note = _reserve_note(s, user_id)
            raise OrderRejected(f"현금이 부족해요. 이 가격이면 최대 {can}주까지 주문할 수 있어요{note}")
    else:
        pos = s.scalar(select(EduPosition).where(EduPosition.user_id == user_id, EduPosition.symbol == symbol))
        mine = exclude.quantity if exclude else 0
        free = (pos.quantity if pos else 0) - reserved_qty(s, user_id, symbol) + mine
        if quantity > free:
            raise OrderRejected(f"보유 수량이 부족해요. 지금 {max(free, 0)}주 팔 수 있어요")


def place_limit_order(
    s: Session, user_id: int, symbol: str, side: str, quantity: int, limit: float, market_price: float,
    tick: int | None = None, limits: tuple[int, int] | None = None,
) -> tuple[EduTrade | None, EduOpenOrder | None]:
    """지정가 주문. 지금 가격으로 바로 체결되면 (trade, None), 미체결로 걸리면 (None, open_order)

    limits: (하한가, 상한가). 범위 밖의 지정가는 거부한다
    """
    if quantity <= 0:
        raise OrderRejected("수량은 1주 이상이어야 해요")
    if side not in ("buy", "sell"):
        raise OrderRejected("side는 buy 또는 sell")
    limit = _limit_price(limit, tick, limits)
    if _marketable(side, limit, market_price):
        return place_order(s, user_id, symbol, side, quantity, market_price), None
    _check_free(s, user_id, symbol, side, quantity, limit)
    o = EduOpenOrder(user_id=user_id, symbol=symbol, side=side, quantity=quantity, price=limit)
    s.add(o)
    s.commit()
    return None, o


def get_open_order(s: Session, user_id: int, order_id: int) -> EduOpenOrder:
    """내 미체결 주문. 체결되면 지워지므로 '없음'과 '그 사이 체결됨'을 구분할 수 없다"""
    o = s.get(EduOpenOrder, order_id)
    if not o or o.user_id != user_id:
        raise OrderRejected("없거나 이미 체결·취소된 주문이에요. 주문 목록을 새로 고쳐 주세요", "ORDER_NOT_MODIFIABLE")
    return o


def modify_order(
    s: Session, user_id: int, order_id: int, price: float | None, quantity: int | None, market_price: float,
    tick: int | None = None, limits: tuple[int, int] | None = None,
) -> tuple[EduTrade | None, EduOpenOrder | None]:
    """미체결 지정가 주문 정정 (가격 변경, 수량은 줄이기만). 주문 ID는 그대로 둔다

    검사는 새 지정가 주문과 같고, 정정한 가격으로 바로 체결할 수 있으면 즉시 체결한다 → (trade, None)
    """
    o = get_open_order(s, user_id, order_id)
    new_qty = o.quantity if quantity is None else quantity
    if new_qty <= 0:
        raise OrderRejected("수량은 1주 이상이어야 해요")
    if new_qty > o.quantity:
        raise OrderRejected(
            f"정정할 때는 수량을 늘릴 수 없어요 (지금 {o.quantity}주). 더 사거나 팔려면 새로 주문하세요",
            "MODIFY_QTY_INCREASE", max_quantity=o.quantity,
        )
    new_price = _limit_price(o.price if price is None else price, tick, limits)
    if _marketable(o.side, new_price, market_price):
        uid, symbol, side = o.user_id, o.symbol, o.side
        s.delete(o)  # 묶어 둔 현금·수량을 풀고 체결
        s.flush()
        try:
            return place_order(s, uid, symbol, side, new_qty, market_price), None
        except OrderRejected:
            s.rollback()  # 체결하지 못하면 원래 주문을 그대로 둔다
            raise
    _check_free(s, user_id, o.symbol, o.side, new_qty, new_price, exclude=o)
    o.price, o.quantity = new_price, new_qty
    s.commit()
    return None, o


def cancel_order(s: Session, user_id: int, order_id: int) -> None:
    o = s.get(EduOpenOrder, order_id)
    if not o or o.user_id != user_id:
        raise OrderRejected("없거나 이미 체결된 주문이에요")
    s.delete(o)
    s.commit()


def cancel_all(s: Session, user_id: int) -> int:
    """미체결 주문 전부 취소 (긴급 정지). 취소한 건수"""
    n = s.execute(delete(EduOpenOrder).where(EduOpenOrder.user_id == user_id)).rowcount
    if n:  # 일괄 삭제는 ORM 이벤트가 없어서 감사 로그를 직접 남긴다
        from app.audit.log import add as audit

        audit(s, user_id, "paper", "paper.cancel_all", origin="system", detail={"count": n})
    s.commit()
    return n or 0


def touches(order: EduOpenOrder, quote: dict) -> bool:
    """재생 분봉이 지정가에 닿았는지: 매수는 저가 ≤ 지정가, 매도는 고가 ≥ 지정가"""
    if order.side == "buy":
        return min(quote.get("low") or quote["price"], quote["price"]) <= order.price
    return max(quote.get("high") or quote["price"], quote["price"]) >= order.price


def match_open_orders(s: Session, quotes: dict[str, dict], user_id: int | None = None) -> list[EduTrade]:
    """quotes(종목 → 재생 분봉)에 닿은 미체결 주문을 지정가로 체결. 체결할 수 없게 된 주문은 취소."""
    q = select(EduOpenOrder).where(EduOpenOrder.symbol.in_(list(quotes)))
    if user_id is not None:
        q = q.where(EduOpenOrder.user_id == user_id)
    filled = []
    for o in list(s.scalars(q.order_by(EduOpenOrder.id))):
        quote = quotes[o.symbol]
        if not quote or not quote.get("price") or not touches(o, quote):
            continue
        uid, symbol, side, qty, price = o.user_id, o.symbol, o.side, o.quantity, o.price
        s.delete(o)  # 묶어 둔 현금·수량을 풀고 체결
        s.flush()
        try:
            filled.append(place_order(s, uid, symbol, side, qty, price, commit=False))
        except OrderRejected:
            pass  # 그 사이 자동매매가 팔아 버린 경우 등: 주문은 취소된 채로 둔다
    s.commit()
    return filled


def open_order_symbols(s: Session) -> list[str]:
    return list(s.scalars(select(EduOpenOrder.symbol).distinct()))


def reset(s: Session, user_id: int) -> None:
    # Order: 자동매매 모의 주문 내역 (이 계좌로 체결된 기록이라 같이 지움). 키움 실주문은 별도 테이블
    for model in (EduPosition, EduTrade, EduOpenOrder, EduPortfolioSnapshot, Order):
        s.execute(delete(model).where(model.user_id == user_id))
    acc = get_or_create(s, user_id)
    acc.cash = acc.initial_cash
    s.commit()


def strategy_names(s: Session, ids: set[int]) -> dict[int, str]:
    if not ids:
        return {}
    return dict(s.execute(select(Strategy.id, Strategy.name).where(Strategy.id.in_(ids))).all())


def trade_history(
    s: Session,
    user_id: int,
    *,
    start: date | None = None,
    end: date | None = None,
    symbol: str | None = None,
    side: str | None = None,
    source: str | None = None,
    limit: int | None = 200,
) -> list[EduTrade]:
    """사용자 거래내역을 기간·종목·매매 구분·주문 경로로 조회한다."""
    q = select(EduTrade).where(EduTrade.user_id == user_id)
    if start:
        q = q.where(EduTrade.created_at >= datetime.combine(start, time.min, tzinfo=timezone.utc))
    if end:
        next_day = datetime.combine(end + timedelta(days=1), time.min, tzinfo=timezone.utc)
        q = q.where(EduTrade.created_at < next_day)
    if symbol:
        q = q.where(EduTrade.symbol == symbol)
    if side:
        q = q.where(EduTrade.side == side)
    if source == "manual":
        q = q.where(EduTrade.strategy_id.is_(None))
    elif source == "auto":
        q = q.where(EduTrade.strategy_id.is_not(None))
    q = q.order_by(EduTrade.created_at.desc(), EduTrade.id.desc())
    if limit is not None:
        q = q.limit(limit)
    return list(s.scalars(q))


def trade_rows(s: Session, trades: list[EduTrade], stock_names: dict[str, str] | None = None) -> list[dict]:
    """거래 모델을 계좌 화면과 내보내기에서 공통으로 쓰는 응답 형식으로 변환한다."""
    stock_names = stock_names or {}
    names = strategy_names(s, {t.strategy_id for t in trades if t.strategy_id is not None})
    return [
        {
            "id": t.id,
            "symbol": t.symbol,
            "name": stock_names.get(t.symbol, t.symbol),
            "side": t.side,
            "quantity": t.quantity,
            "price": t.price,
            "fee": t.fee,
            "realized_pnl": t.realized_pnl,
            "strategy_id": t.strategy_id,
            "strategy_name": None if t.strategy_id is None else names.get(t.strategy_id, "삭제된 전략"),
            "created_at": t.created_at.isoformat(),
        }
        for t in trades
    ]


def strategy_stats(s: Session, user_id: int) -> list[dict]:
    """직접 주문과 전략별 성과: 거래 수, 매수·매도 수, 실현손익, 승률(수익 난 매도 / 전체 매도)

    직접 주문이 맨 앞, 나머지는 거래가 많은 전략 순. 삭제된 전략도 기록은 남는다.
    """
    groups: dict[int | None, dict] = {}
    for strategy_id, side, pnl in s.execute(
        select(EduTrade.strategy_id, EduTrade.side, EduTrade.realized_pnl).where(EduTrade.user_id == user_id)
    ):
        g = groups.setdefault(strategy_id, {"trades": 0, "buys": 0, "sells": 0, "wins": 0, "realized_pnl": 0})
        g["trades"] += 1
        if side == "buy":
            g["buys"] += 1
        else:
            g["sells"] += 1
            g["wins"] += 1 if (pnl or 0) > 0 else 0
            g["realized_pnl"] += pnl or 0
    names = strategy_names(s, {k for k in groups if k is not None})
    rows = [
        {
            "strategy_id": k,
            "name": "직접 주문" if k is None else names.get(k, "삭제된 전략"),
            "auto": k is not None,
            **g,
            "realized_pnl": g["realized_pnl"],
            "win_rate": round(g["wins"] / g["sells"] * 100, 1) if g["sells"] else None,
        }
        for k, g in groups.items()
    ]
    return sorted(rows, key=lambda x: (x["auto"], -x["trades"]))


def snapshot(s: Session, user_id: int, prices: dict[str, dict]) -> dict:
    """계좌 요약. prices: 종목코드 → 최신 시세(dict, name·price 포함)"""
    acc = get_or_create(s, user_id)
    positions = []
    for p in s.scalars(select(EduPosition).where(EduPosition.user_id == user_id).order_by(EduPosition.symbol)):
        now = prices.get(p.symbol, {}).get("price", p.avg_price)
        value = now * p.quantity
        positions.append(
            {
                "symbol": p.symbol,
                "name": prices.get(p.symbol, {}).get("name", p.symbol),
                "quantity": p.quantity,
                "avg_price": won(p.avg_price),
                "price": now,
                "price_source": prices.get(p.symbol, {}).get("source", "fallback"),
                "price_date": prices.get(p.symbol, {}).get("price_date"),
                "value": won(value),
                "pnl": won((now - p.avg_price) * p.quantity),
                "return_pct": round((now / p.avg_price - 1) * 100, 2),
            }
        )
    stock_value = sum(x["value"] for x in positions)
    equity = acc.cash + stock_value
    trades = list(
        s.scalars(select(EduTrade).where(EduTrade.user_id == user_id).order_by(EduTrade.id.desc()).limit(30))
    )
    realized = s.scalars(select(EduTrade.realized_pnl).where(EduTrade.user_id == user_id, EduTrade.side == "sell"))
    pending = open_orders(s, user_id)
    locked_cash = sum(buy_cost(o.price, o.quantity) for o in pending if o.side == "buy")
    for x in positions:
        x["sellable"] = x["quantity"] - sum(o.quantity for o in pending if o.side == "sell" and o.symbol == x["symbol"])
    return {
        "initial_cash": acc.initial_cash,
        "cash": acc.cash,
        "available_cash": acc.cash - locked_cash,  # 미체결 매수에 묶인 현금을 뺀 주문 가능 금액
        "open_orders": [
            {
                "id": o.id,
                "symbol": o.symbol,
                "name": prices.get(o.symbol, {}).get("name", o.symbol),
                "side": o.side,
                "quantity": o.quantity,
                "price": o.price,
                "created_at": o.created_at.isoformat(),
            }
            for o in pending
        ],
        "stock_value": stock_value,
        "equity": equity,
        "return_pct": round((equity / acc.initial_cash - 1) * 100, 2),
        "realized_pnl": sum(x or 0 for x in realized),
        "positions": positions,
        "trades": trade_rows(s, trades, {code: quote.get("name", code) for code, quote in prices.items()}),
        "strategy_stats": strategy_stats(s, user_id),
    }


def portfolio_analysis(snap: dict, master: dict[str, dict] | None = None) -> dict:
    """계좌 스냅샷으로 현재 포트폴리오 비중과 집중도를 계산한다.

    비중의 분모는 현금을 포함한 총자산이다. 종목이 없는 계좌도 동일한 응답
    형태를 반환해 프론트에서 별도 예외 처리 없이 안내할 수 있게 한다.
    """
    master = master or {}
    equity = max(float(snap.get("equity") or 0), 0)

    def weight(value: float) -> float:
        return round(value / equity * 100, 2) if equity else 0.0

    stocks = []
    sectors: dict[str, float] = {}
    unrealized_pnl = 0.0
    for pos in snap.get("positions", []):
        value = float(pos.get("value") or 0)
        pnl = float(pos.get("pnl") or 0)
        sector = master.get(pos["symbol"], {}).get("sector") or "기타"
        unrealized_pnl += pnl
        sectors[sector] = sectors.get(sector, 0) + value
        stocks.append(
            {
                "symbol": pos["symbol"],
                "name": pos.get("name") or pos["symbol"],
                "sector": sector,
                "value": round(value),
                "weight_pct": weight(value),
                "pnl": round(pnl),
                "return_pct": pos.get("return_pct", 0),
            }
        )
    stocks.sort(key=lambda row: row["value"], reverse=True)
    sector_rows = sorted(
        (
            {"sector": name, "value": round(value), "weight_pct": weight(value)}
            for name, value in sectors.items()
        ),
        key=lambda row: row["value"],
        reverse=True,
    )
    max_weight = stocks[0]["weight_pct"] if stocks else 0.0
    if not stocks:
        risk = {
            "level": "neutral",
            "label": "보유 없음",
            "message": "종목을 매수하면 현재 자산 배분과 집중 위험을 분석해 드려요.",
        }
    elif max_weight >= 50:
        risk = {
            "level": "danger",
            "label": "집중 위험",
            "message": "한 종목 비중이 50% 이상이에요. 여러 종목으로 나누는 연습을 해보세요.",
        }
    elif max_weight >= 30:
        risk = {
            "level": "caution",
            "label": "집중 주의",
            "message": "한 종목 비중이 30% 이상이에요. 추가 매수 전에 전체 비중을 확인하세요.",
        }
    else:
        risk = {"level": "good", "label": "분산 양호", "message": "현재 한 종목에 지나치게 집중된 상태는 아니에요."}
    return {
        "equity": round(equity),
        "cash": round(float(snap.get("cash") or 0)),
        "stock_value": round(float(snap.get("stock_value") or 0)),
        "cash_weight_pct": weight(float(snap.get("cash") or 0)),
        "stock_weight_pct": weight(float(snap.get("stock_value") or 0)),
        "unrealized_pnl": round(unrealized_pnl),
        "realized_pnl": round(float(snap.get("realized_pnl") or 0)),
        "position_count": len(stocks),
        "sector_count": len(sector_rows),
        "max_stock_weight_pct": max_weight,
        "concentration": risk,
        "stocks": stocks,
        "sectors": sector_rows,
    }


PERFORMANCE_PERIODS = (("1일", 1), ("1주", 7), ("1개월", 30))


def save_portfolio_snapshot(s: Session, user_id: int, equity: float, day: date | None = None) -> None:
    """오늘 계좌 가치를 저장한다. 같은 날 다시 조회하면 최신 가치로 갱신한다."""
    day = day or date.today()
    row = s.scalar(
        select(EduPortfolioSnapshot).where(
            EduPortfolioSnapshot.user_id == user_id,
            EduPortfolioSnapshot.snapshot_date == day,
        )
    )
    if row:
        row.equity = equity
    else:
        s.add(EduPortfolioSnapshot(user_id=user_id, snapshot_date=day, equity=equity))
    s.commit()


def portfolio_performance(
    s: Session,
    user_id: int,
    current_equity: float,
    benchmark: dict[int, float | None] | None = None,
    day: date | None = None,
) -> list[dict]:
    """현재 계좌 가치와 각 기준일 이전의 가장 가까운 기록을 비교한다."""
    day = day or date.today()
    benchmark = benchmark or {}
    rows = list(
        s.scalars(
            select(EduPortfolioSnapshot)
            .where(EduPortfolioSnapshot.user_id == user_id, EduPortfolioSnapshot.snapshot_date < day)
            .order_by(EduPortfolioSnapshot.snapshot_date.desc())
        )
    )
    result = []
    for label, days in PERFORMANCE_PERIODS:
        target = day - timedelta(days=days)
        previous = next((row for row in rows if row.snapshot_date <= target), None)
        portfolio_return = None
        if previous and previous.equity:
            portfolio_return = round((current_equity / previous.equity - 1) * 100, 2)
        benchmark_return = benchmark.get(days)
        result.append(
            {
                "label": label,
                "days": days,
                "base_date": previous.snapshot_date.isoformat() if previous else None,
                "portfolio_return_pct": portfolio_return,
                "benchmark_return_pct": benchmark_return,
                "excess_return_pct": (
                    round(portfolio_return - benchmark_return, 2)
                    if portfolio_return is not None and benchmark_return is not None
                    else None
                ),
            }
        )
    return result


def symbols(s: Session, user_id: int) -> list[str]:
    """평가·표시에 시세가 필요한 종목 (보유 + 미체결 + 최근 거래)"""
    held = [
        *s.scalars(select(EduPosition.symbol).where(EduPosition.user_id == user_id)),
        *s.scalars(select(EduOpenOrder.symbol).where(EduOpenOrder.user_id == user_id)),
    ]
    traded = s.scalars(
        select(EduTrade.symbol).where(EduTrade.user_id == user_id).order_by(EduTrade.id.desc()).limit(30)
    )
    return list(dict.fromkeys([*held, *traded]))


# ---------- 관심종목 ----------
MAX_WATCH = 30


def watchlist(s: Session, user_id: int) -> list[str]:
    return list(s.scalars(select(EduWatch.symbol).where(EduWatch.user_id == user_id).order_by(EduWatch.id)))


def add_watch(s: Session, user_id: int, symbol: str) -> list[str]:
    current = watchlist(s, user_id)
    if symbol not in current:
        if len(current) >= MAX_WATCH:
            raise OrderRejected(f"관심종목은 최대 {MAX_WATCH}개까지 담을 수 있어요")
        s.add(EduWatch(user_id=user_id, symbol=symbol))
        s.commit()
    return watchlist(s, user_id)


def remove_watch(s: Session, user_id: int, symbol: str) -> list[str]:
    s.execute(delete(EduWatch).where(EduWatch.user_id == user_id, EduWatch.symbol == symbol))
    s.commit()
    return watchlist(s, user_id)
