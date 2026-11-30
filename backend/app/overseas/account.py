from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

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


def get_or_create(s: Session, user_id: int) -> OverseasAccount:
    row = s.get(OverseasAccount, user_id)
    if row is None:
        row = OverseasAccount(
            user_id=user_id,
            initial_cash_cents=INITIAL_CASH_CENTS,
            cash_cents=INITIAL_CASH_CENTS,
        )
        s.add(row)
        s.commit()
    return row


def place_order(s: Session, user_id: int, symbol: str, side: str, quantity: int, price: float) -> OverseasTrade:
    if quantity < 1:
        raise OrderRejected("수량은 1주 이상이어야 해요")
    price_cents = cents(price)
    if price_cents <= 0:
        raise OrderRejected("현재가를 확인할 수 없어요")
    account = get_or_create(s, user_id)
    position = s.scalar(
        select(OverseasPosition).where(
            OverseasPosition.user_id == user_id,
            OverseasPosition.symbol == symbol,
        )
    )
    fee = fee_of(price_cents, quantity)
    realized = None
    if side == "buy":
        cost = price_cents * quantity + fee
        if cost > account.cash_cents:
            maximum = int(account.cash_cents // (price_cents * (1 + float(FEE_RATE))))
            raise OrderRejected(f"달러 잔고가 부족해요. 최대 {maximum}주까지 살 수 있어요")
        account.cash_cents -= cost
        if position:
            total = position.avg_price_cents * position.quantity + price_cents * quantity
            position.quantity += quantity
            position.avg_price_cents = round(total / position.quantity)
        else:
            s.add(
                OverseasPosition(
                    user_id=user_id,
                    symbol=symbol,
                    quantity=quantity,
                    avg_price_cents=price_cents,
                )
            )
    elif side == "sell":
        held = position.quantity if position else 0
        if quantity > held:
            raise OrderRejected(f"보유 수량이 부족해요. 현재 {held}주 보유 중이에요")
        account.cash_cents += price_cents * quantity - fee
        realized = (price_cents - position.avg_price_cents) * quantity - fee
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
    )
    s.add(trade)
    s.commit()
    s.refresh(trade)
    return trade


def snapshot(s: Session, user_id: int, quotes: dict[str, dict]) -> dict:
    account = get_or_create(s, user_id)
    positions = []
    stock_value_cents = 0
    for row in s.scalars(
        select(OverseasPosition)
        .where(OverseasPosition.user_id == user_id)
        .order_by(OverseasPosition.symbol)
    ):
        price_cents = cents(quotes.get(row.symbol, {}).get("price") or dollars(row.avg_price_cents))
        value = price_cents * row.quantity
        profit = (price_cents - row.avg_price_cents) * row.quantity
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
        "created_at": row.created_at.isoformat(),
    }


def reset(s: Session, user_id: int) -> dict:
    s.execute(delete(OverseasTrade).where(OverseasTrade.user_id == user_id))
    s.execute(delete(OverseasPosition).where(OverseasPosition.user_id == user_id))
    account = get_or_create(s, user_id)
    account.initial_cash_cents = INITIAL_CASH_CENTS
    account.cash_cents = INITIAL_CASH_CENTS
    s.commit()
    return snapshot(s, user_id, {})
