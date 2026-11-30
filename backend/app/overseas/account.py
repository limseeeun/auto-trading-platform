from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.overseas.fx import to_krw
from app.overseas.models import OverseasAccount, OverseasPosition, OverseasTrade

INITIAL_CASH_CENTS = 10_000_000  # $100,000
FEE_RATE = Decimal("0.0025")  # 교육용 해외주식 매매 수수료 0.25%


class OrderRejected(ValueError):
    pass


def cents(value: float | str | Decimal) -> int:
    return int((Decimal(str(value)) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def dollars(value: int) -> float:
    return value / 100


def fee_of(price_cents: int, quantity: int) -> int:
    return int((Decimal(price_cents * quantity) * FEE_RATE).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def get_or_create(s: Session, user_id: int, fx_rate: float | None = None) -> OverseasAccount:
    row = s.get(OverseasAccount, user_id)
    if row is None:
        row = OverseasAccount(
            user_id=user_id,
            initial_cash_cents=INITIAL_CASH_CENTS,
            cash_cents=INITIAL_CASH_CENTS,
            initial_fx_rate=fx_rate,
        )
        s.add(row)
        s.commit()
    elif fx_rate is not None:
        _fill_missing_rates(s, row, fx_rate)
    return row


def _fill_missing_rates(s: Session, account: OverseasAccount, fx_rate: float) -> None:
    """환율을 기록하기 전에 만든 계좌·보유 종목은 처음 환율을 알게 된 시점의 환율을 기준으로 삼는다."""
    changed = False
    if account.initial_fx_rate is None:
        account.initial_fx_rate = fx_rate
        changed = True
    for position in s.scalars(
        select(OverseasPosition).where(
            OverseasPosition.user_id == account.user_id,
            OverseasPosition.avg_fx_rate.is_(None),
        )
    ):
        position.avg_fx_rate = fx_rate
        changed = True
    if changed:
        s.commit()


def place_order(
    s: Session, user_id: int, symbol: str, side: str, quantity: int, price: float, fx_rate: float | None = None
) -> OverseasTrade:
    """시장가 체결. fx_rate는 체결 당시 달러/원 환율이고, 모르면 원화 관련 값만 비워 둔다."""
    if quantity < 1:
        raise OrderRejected("수량은 1주 이상이어야 해요")
    price_cents = cents(price)
    if price_cents <= 0:
        raise OrderRejected("현재가를 확인할 수 없어요")
    account = get_or_create(s, user_id, fx_rate)
    position = s.scalar(
        select(OverseasPosition).where(
            OverseasPosition.user_id == user_id,
            OverseasPosition.symbol == symbol,
        )
    )
    fee = fee_of(price_cents, quantity)
    realized = None
    realized_krw = None
    if side == "buy":
        cost = price_cents * quantity + fee
        if cost > account.cash_cents:
            maximum = int(account.cash_cents // (price_cents * (1 + float(FEE_RATE))))
            raise OrderRejected(f"달러 잔고가 부족해요. 최대 {maximum}주까지 살 수 있어요")
        account.cash_cents -= cost
        if position:
            held_cost = position.avg_price_cents * position.quantity
            total = held_cost + price_cents * quantity
            if fx_rate is not None:
                # 매수 금액으로 가중 평균해야 평단 × 수량 × 평균 환율이 원화 매입금액과 같아진다
                held_rate = position.avg_fx_rate if position.avg_fx_rate is not None else fx_rate
                position.avg_fx_rate = (held_cost * held_rate + price_cents * quantity * fx_rate) / total
            position.quantity += quantity
            position.avg_price_cents = round(total / position.quantity)
        else:
            s.add(
                OverseasPosition(
                    user_id=user_id,
                    symbol=symbol,
                    quantity=quantity,
                    avg_price_cents=price_cents,
                    avg_fx_rate=fx_rate,
                )
            )
    elif side == "sell":
        held = position.quantity if position else 0
        if quantity > held:
            raise OrderRejected(f"보유 수량이 부족해요. 현재 {held}주 보유 중이에요")
        account.cash_cents += price_cents * quantity - fee
        realized = (price_cents - position.avg_price_cents) * quantity - fee
        if fx_rate is not None and position.avg_fx_rate is not None:
            # 원화로 받은 돈(매도 당시 환율) - 원화로 들인 돈(매수 당시 환율)
            proceeds = (price_cents * quantity - fee) * fx_rate
            cost = position.avg_price_cents * quantity * position.avg_fx_rate
            realized_krw = round((proceeds - cost) / 100)
        position.quantity -= quantity
        if position.quantity == 0:
            s.delete(position)
    else:
        raise OrderRejected("side는 buy 또는 sell이어야 해요")
    trade = OverseasTrade(
        user_id=user_id,
        symbol=symbol,
        side=side,
        quantity=quantity,
        price_cents=price_cents,
        fee_cents=fee,
        realized_pnl_cents=realized,
        fx_rate=fx_rate,
        realized_pnl_krw=realized_krw,
    )
    s.add(trade)
    s.commit()
    s.refresh(trade)
    return trade


def snapshot(
    s: Session,
    user_id: int,
    quotes: dict[str, dict],
    fx_rate: float | None = None,
    rate_date: str | None = None,
) -> dict:
    """달러 기준 계좌 현황. fx_rate(현재 달러/원 환율)를 주면 원화 환산과 주가·환율 손익 분리를 함께 계산한다."""
    account = get_or_create(s, user_id, fx_rate)
    positions = []
    stock_value_cents = 0
    for row in s.scalars(
        select(OverseasPosition)
        .where(OverseasPosition.user_id == user_id)
        .order_by(OverseasPosition.symbol)
    ):
        price_cents = cents(quotes.get(row.symbol, {}).get("price") or dollars(row.avg_price_cents))
        value = price_cents * row.quantity
        cost = row.avg_price_cents * row.quantity
        profit = value - cost
        stock_value_cents += value
        positions.append(
            {
                "symbol": row.symbol,
                "quantity": row.quantity,
                "avg_price": dollars(row.avg_price_cents),
                "price": dollars(price_cents),
                "value": dollars(value),
                "profit": dollars(profit),
                "profit_rate": round((price_cents / row.avg_price_cents - 1) * 100, 2),
                **_position_krw(value, cost, row.avg_fx_rate, fx_rate),
            }
        )
    trades = list(
        s.scalars(
            select(OverseasTrade)
            .where(OverseasTrade.user_id == user_id)
            .order_by(OverseasTrade.id.desc())
            .limit(30)
        )
    )
    total = account.cash_cents + stock_value_cents
    return {
        "initial_cash": dollars(account.initial_cash_cents),
        "cash": dollars(account.cash_cents),
        "stock_value": dollars(stock_value_cents),
        "total_assets": dollars(total),
        "profit": dollars(total - account.initial_cash_cents),
        "profit_rate": round((total / account.initial_cash_cents - 1) * 100, 2),
        "positions": positions,
        "trades": [trade_out(row) for row in trades],
        "fx": _fx_summary(account, total, stock_value_cents, fx_rate, rate_date),
    }


def _position_krw(value: int, cost: int, buy_rate: float | None, fx_rate: float | None) -> dict:
    """보유 종목의 원화 환산. 원화 손익 = 주가 손익(현재 환율로 환산) + 환차손익(매수 뒤 환율 변화)"""
    value_krw = to_krw(value, fx_rate)
    cost_krw = to_krw(cost, buy_rate)
    known = value_krw is not None and cost_krw is not None
    price_profit_krw = to_krw(value - cost, fx_rate) if known else None
    return {
        "avg_fx_rate": round(buy_rate, 2) if buy_rate is not None else None,
        "value_krw": value_krw,
        "cost_krw": cost_krw,
        "profit_krw": value_krw - cost_krw if known else None,
        "price_profit_krw": price_profit_krw,
        "fx_profit_krw": value_krw - cost_krw - price_profit_krw if known else None,
    }


def _fx_summary(
    account: OverseasAccount, total: int, stock_value: int, fx_rate: float | None, rate_date: str | None
) -> dict | None:
    """계좌 전체의 원화 환산. 원화 손익 = 달러 손익(현재 환율로 환산) + 환차손익(시작 뒤 환율 변화)"""
    base_rate = account.initial_fx_rate
    if fx_rate is None or base_rate is None:
        return None
    total_krw = to_krw(total, fx_rate)
    initial_krw = to_krw(account.initial_cash_cents, base_rate)
    price_profit_krw = to_krw(total - account.initial_cash_cents, fx_rate)
    return {
        "usd_krw": fx_rate,
        "rate_date": rate_date or None,
        "base_rate": round(base_rate, 2),
        "initial_cash_krw": initial_krw,
        "cash_krw": to_krw(account.cash_cents, fx_rate),
        "stock_value_krw": to_krw(stock_value, fx_rate),
        "total_assets_krw": total_krw,
        "profit_krw": total_krw - initial_krw,
        "profit_rate_krw": round((total_krw / initial_krw - 1) * 100, 2),
        "price_profit_krw": price_profit_krw,
        "fx_profit_krw": total_krw - initial_krw - price_profit_krw,
    }


def trade_out(row: OverseasTrade) -> dict:
    return {
        "id": row.id,
        "symbol": row.symbol,
        "side": row.side,
        "quantity": row.quantity,
        "price": dollars(row.price_cents),
        "fee": dollars(row.fee_cents),
        "realized_pnl": dollars(row.realized_pnl_cents) if row.realized_pnl_cents is not None else None,
        "fx_rate": round(row.fx_rate, 2) if row.fx_rate is not None else None,
        "amount_krw": to_krw(row.price_cents * row.quantity, row.fx_rate),
        "realized_pnl_krw": row.realized_pnl_krw,
        "created_at": row.created_at.isoformat(),
    }


def reset(s: Session, user_id: int, fx_rate: float | None = None, rate_date: str | None = None) -> dict:
    s.execute(delete(OverseasTrade).where(OverseasTrade.user_id == user_id))
    s.execute(delete(OverseasPosition).where(OverseasPosition.user_id == user_id))
    account = get_or_create(s, user_id)
    account.initial_cash_cents = INITIAL_CASH_CENTS
    account.cash_cents = INITIAL_CASH_CENTS
    account.initial_fx_rate = fx_rate  # 초기화한 시점의 환율부터 다시 원화 손익을 계산한다
    s.commit()
    return snapshot(s, user_id, {}, fx_rate, rate_date)
