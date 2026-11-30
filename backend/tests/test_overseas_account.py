import pytest

from app import db
from app.overseas import account
from app.overseas.master import OverseasMaster


def test_overseas_account_buy_sell_and_snapshot(sqlite_db):
    with db.new_session() as session:
        bought = account.place_order(session, 1, "AAPL", "buy", 10, 100.0)
        assert account.trade_out(bought)["fee"] == 2.5

        snap = account.snapshot(session, 1, {"AAPL": {"price": 110.0}})
        assert snap["cash"] == 98_997.5
        assert snap["stock_value"] == 1_100.0
        assert snap["positions"][0]["profit"] == 100.0
        assert snap["positions"][0]["profit_rate"] == 10.0

        sold = account.place_order(session, 1, "AAPL", "sell", 4, 110.0)
        assert account.trade_out(sold)["realized_pnl"] == 38.9
        snap = account.snapshot(session, 1, {"AAPL": {"price": 110.0}})
        assert snap["positions"][0]["quantity"] == 6


def test_overseas_account_rejects_insufficient_cash_and_holdings(sqlite_db):
    with db.new_session() as session:
        with pytest.raises(account.OrderRejected, match="달러 잔고"):
            account.place_order(session, 1, "NVDA", "buy", 10_000, 200.0)
        with pytest.raises(account.OrderRejected, match="보유 수량"):
            account.place_order(session, 1, "TSLA", "sell", 1, 300.0)


def test_overseas_account_reset(sqlite_db):
    with db.new_session() as session:
        account.place_order(session, 1, "MSFT", "buy", 2, 500.0)
        snap = account.reset(session, 1)
        assert snap["cash"] == 100_000.0
        assert snap["positions"] == []
        assert snap["trades"] == []


def test_overseas_master_parses_only_stocks():
    stock = "US\tNAS\tNAS\tNASDAQ\tAAPL\tAAPL\t애플\tApple Inc\t2\tUSD"
    etf = "US\tNAS\tNAS\tNASDAQ\tQQQ\tQQQ\t인베스코QQQ\tInvesco QQQ\t3\tUSD"
    rows = OverseasMaster.parse(f"{stock}\n{etf}\n".encode("cp949"), "NAS")
    assert rows == [
        {
            "symbol": "AAPL",
            "name": "애플",
            "english_name": "Apple Inc",
            "exchange": "NAS",
        }
    ]
