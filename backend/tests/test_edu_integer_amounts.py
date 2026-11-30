"""가상계좌 금액 정수(원 단위) 저장"""

import pytest

from app import db
from app.edu import account
from app.edu.models import EduAccount, EduOpenOrder, EduTrade


@pytest.mark.parametrize(
    ("amount", "expected"), [(0.5, 1), (1.5, 2), (2.5, 3), (2.49, 2), (-0.5, 0), (10_000.0, 10_000)]
)
def test_won_rounds_half_up(amount, expected):
    # 파이썬 round()는 2.5 → 2 (짝수 쪽) 이라 쓰지 않는다
    assert account.won(amount) == expected


def test_fee_and_buy_cost_are_integers():
    # 70,000원 × 3주 = 210,000원, 수수료 0.015% = 31.5원 → 32원
    assert account.fee_of(210_000) == 32
    assert account.buy_cost(70_000, 3) == 210_032
    assert isinstance(account.buy_cost(70_000, 3), int)


def test_fractional_quote_is_filled_in_whole_won(sqlite_db):
    with db.new_session() as s:
        buy = account.place_order(s, 1, "005930", "buy", 3, 70_000.4)
        sell = account.place_order(s, 1, "005930", "sell", 3, 71_000.6)
        assert (buy.price, sell.price) == (70_000, 71_001)
        acc = s.get(EduAccount, 1)
        assert acc.cash == account.INITIAL_CASH - 210_032 + 213_003 - 32
        for value in (acc.cash, buy.fee, sell.fee, sell.realized_pnl):
            assert isinstance(value, int)


def test_stored_values_read_back_as_int(sqlite_db):
    with db.new_session() as s:
        account.place_order(s, 1, "005930", "buy", 1, 70_000)
        account.place_limit_order(s, 1, "005930", "buy", 1, 69_000.0, market_price=70_000)
    with db.new_session() as s:  # 새 세션에서 DB 값을 다시 읽는다
        trade = s.query(EduTrade).one()
        order = s.query(EduOpenOrder).one()
        acc = s.get(EduAccount, 1)
        assert all(type(v) is int for v in (trade.price, trade.fee, order.price, acc.cash, acc.initial_cash))


def test_snapshot_amounts_are_integers(sqlite_db):
    with db.new_session() as s:
        account.place_order(s, 1, "005930", "buy", 3, 70_000)
        account.place_order(s, 1, "005930", "buy", 4, 70_100)  # 평균 단가 70,057.14…원
        snap = account.snapshot(s, 1, {"005930": {"price": 70_500, "name": "삼성전자"}})
        for key in ("cash", "available_cash", "equity", "stock_value", "realized_pnl", "initial_cash"):
            assert type(snap[key]) is int, key
        pos = snap["positions"][0]
        assert pos["avg_price"] == 70_057 and type(pos["value"]) is int and type(pos["pnl"]) is int
