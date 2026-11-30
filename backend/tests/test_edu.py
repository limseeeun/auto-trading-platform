import asyncio
from datetime import date

import pytest
from fastapi.testclient import TestClient

from app import db
from app.edu import account, progress
from app.edu.curriculum import ORDER, UNITS
from app.history.kis_minutes import KisMinuteClient
from app.history.public_data import PublicStockClient
from app.main import app
from app.market.cache import save_tick
from app.market.sources import make_tick
from app.price_alerts import service as price_alert_service
from tests.conftest import login


# ---------- 진도 로직 ----------
def test_stars():
    assert progress.stars_for(8, 8) == 3
    assert progress.stars_for(6, 8) == 2
    assert progress.stars_for(3, 8) == 1


def test_level_info():
    assert progress.level_info(0) == {"level": 1, "xp_in_level": 0, "xp_for_next": 50}
    assert progress.level_info(130)["level"] == 3


def test_unlock_order_and_xp(sqlite_db):
    with db.new_session() as s:
        with pytest.raises(progress.LessonLocked):
            progress.complete_lesson(s, 1, "u1-l2", 5, 5)  # 1-1을 안 했으면 잠김
        r = progress.complete_lesson(s, 1, "u1-l1", 5, 5)
        assert r["first_time"] and r["xp_gained"] == 15 and r["stars"] == 3
        assert set(r["new_badges"]) == {"first_lesson", "perfect"}

        again = progress.complete_lesson(s, 1, "u1-l1", 3, 5)  # 복습: 절반 XP, 별점은 최고 기록 유지
        assert again["xp_gained"] == 5 and not again["first_time"]
        lesson = again["units"][0]["lessons"][0]
        assert lesson["stars"] == 3 and again["units"][0]["lessons"][1]["unlocked"]
        with pytest.raises(KeyError):
            progress.complete_lesson(s, 1, "u9-l9", 5, 5)  # 없는 레슨


def test_streak(sqlite_db):
    with db.new_session() as s:
        for i, d in enumerate([date(2026, 11, 1), date(2026, 11, 2), date(2026, 11, 3)]):
            progress.complete_lesson(s, 1, ORDER[i], 4, 4, day=d)
        p = s.get(progress.EduProgress, 1)
        assert p.streak == 3 and p.best_streak == 3
        progress.complete_lesson(s, 1, ORDER[3], 4, 4, day=date(2026, 11, 5))  # 하루 건너뜀
        assert p.streak == 1 and p.best_streak == 3
        assert "streak_3" in progress.badges(s, 1)


def test_unit_badge(sqlite_db):
    with db.new_session() as s:
        for lid in [x["id"] for x in UNITS[0]["lessons"]]:
            r = progress.complete_lesson(s, 1, lid, 2, 4)
        assert "unit_u1" in r["new_badges"]


# ---------- 교육용 계좌 ----------
def test_account_orders(sqlite_db):
    with db.new_session() as s:
        acc = account.get_or_create(s, 1)
        assert acc.cash == account.INITIAL_CASH
        with pytest.raises(account.OrderRejected, match="최대"):
            account.place_order(s, 1, "005930", "buy", 1000, 70000)  # 7천만 원 > 1천만 원
        with pytest.raises(account.OrderRejected, match="보유 수량"):
            account.place_order(s, 1, "005930", "sell", 1, 70000)

        account.place_order(s, 1, "005930", "buy", 10, 70000)
        account.place_order(s, 1, "005930", "buy", 10, 72000)
        snap = account.snapshot(s, 1, {"005930": {"name": "삼성전자", "price": 75000}})
        pos = snap["positions"][0]
        assert pos["quantity"] == 20 and pos["avg_price"] == 71000  # 평균 단가
        assert pos["return_pct"] == pytest.approx(5.63, abs=0.01)

        t = account.place_order(s, 1, "005930", "sell", 20, 75000)
        buy_fee = 71000 * 20 * account.FEE_PCT / 100  # 평균 단가 기준 매수 수수료
        assert t.realized_pnl == round(4000 * 20 - t.fee - buy_fee)
        snap = account.snapshot(s, 1, {})
        assert snap["positions"] == [] and snap["realized_pnl"] > 0
        assert set(progress.badges(s, 1)) >= {"first_trade", "first_profit"}

        account.reset(s, 1)
        snap = account.snapshot(s, 1, {})
        assert snap["cash"] == account.INITIAL_CASH and snap["trades"] == []


def test_portfolio_analysis_weights_and_concentration(sqlite_db):
    with db.new_session() as s:
        empty = account.portfolio_analysis(account.snapshot(s, 1, {}))
        assert empty["concentration"]["level"] == "neutral"
        account.place_order(s, 1, "005930", "buy", 100, 70000)
        snap = account.snapshot(s, 1, {"005930": {"name": "삼성전자", "price": 75000}})
        result = account.portfolio_analysis(snap, {"005930": {"sector": "전기·전자"}})
        assert result["position_count"] == 1 and result["sector_count"] == 1
        # 매수 수수료와 50만 원 평가이익이 반영된 현재 총자산 대비 비중
        assert result["stocks"][0]["weight_pct"] == pytest.approx(71.44, abs=0.1)
        assert result["sectors"][0]["sector"] == "전기·전자"
        assert result["unrealized_pnl"] == 500000
        assert result["concentration"]["level"] == "danger"


def test_portfolio_performance_uses_historical_snapshots(sqlite_db):
    with db.new_session() as s:
        account.save_portfolio_snapshot(s, 1, 9_000_000, day=date(2026, 10, 1))
        account.save_portfolio_snapshot(s, 1, 9_500_000, day=date(2026, 10, 24))
        account.save_portfolio_snapshot(s, 1, 9_800_000, day=date(2026, 10, 30))
        rows = account.portfolio_performance(
            s,
            1,
            10_000_000,
            benchmark={1: 1.0, 7: 2.0, 30: 3.0},
            day=date(2026, 10, 31),
        )
        assert rows[0]["portfolio_return_pct"] == pytest.approx(2.04)
        assert rows[1]["portfolio_return_pct"] == pytest.approx(5.26)
        assert rows[2]["portfolio_return_pct"] == pytest.approx(11.11)
        assert rows[0]["excess_return_pct"] == pytest.approx(1.04)


def test_realized_pnl_includes_both_fees(sqlite_db):
    """사자마자 같은 가격에 팔면 실현손익은 매수·매도 수수료만큼 손해이고, 현금 감소액과 같아야 한다"""
    with db.new_session() as s:
        account.place_order(s, 1, "005930", "buy", 10, 70000)
        t = account.place_order(s, 1, "005930", "sell", 10, 70000)
        fees = 2 * round(70000 * 10 * account.FEE_PCT / 100)
        assert t.realized_pnl == -fees
        assert account.get_or_create(s, 1).cash - account.INITIAL_CASH == pytest.approx(t.realized_pnl, abs=1)


def test_realized_pnl_partial_sell(sqlite_db):
    """나눠 팔면 판 수량만큼의 매수 수수료만 빠진다"""
    with db.new_session() as s:
        account.place_order(s, 1, "005930", "buy", 10, 70000)
        first = account.place_order(s, 1, "005930", "sell", 4, 72000)
        second = account.place_order(s, 1, "005930", "sell", 6, 72000)
        assert first.realized_pnl == account.realized_pnl(70000, 72000, 4, first.fee)
        total = first.realized_pnl + second.realized_pnl
        assert account.get_or_create(s, 1).cash - account.INITIAL_CASH == pytest.approx(total, abs=1)


# ---------- API ----------
@pytest.fixture
def client(sqlite_db, fake_redis, monkeypatch):
    monkeypatch.setattr("app.main.settings.enable_consumer", False)
    monkeypatch.setattr("app.main.settings.public_data_service_key", "test-key")
    monkeypatch.setattr("app.main.aioredis.from_url", lambda *a, **k: fake_redis)

    async def latest(self, symbol, end=None):
        return {
            "symbol": symbol,
            "price": 79600,
            "price_date": "2024-01-02",
            "source": "public_data",
        }

    async def daily(self, symbol, start, end):
        return [
            {"date": "2024-01-02", "open": 78000, "high": 79800, "low": 78200,
             "close": 79600, "volume": 1000},
            {"date": "2024-01-03", "open": 79000, "high": 80000, "low": 78000,
             "close": 78500, "volume": 1200},
        ]

    async def master(self):
        return [
            {
                "code": "005930",
                "name": "삼성전자",
                "market": "KOSPI",
                "sector": "전기·전자",
                "warning": None,
            }
        ]

    async def kospi_daily(self, days=40):
        return [
            {"date": date(2026, 10, 30), "close": 2500.0},
            {"date": date(2026, 11, 6), "close": 2525.0},
            {"date": date(2026, 11, 28), "close": 2550.0},
        ]

    monkeypatch.setattr(PublicStockClient, "latest", latest)
    monkeypatch.setattr(PublicStockClient, "daily", daily)
    monkeypatch.setattr(PublicStockClient, "master", master)
    monkeypatch.setattr(KisMinuteClient, "kospi_daily", kospi_daily)
    with TestClient(app) as c:
        yield c


def test_edu_api(client, fake_redis):
    assert client.get("/edu/progress").status_code == 401
    login(client)
    prog = client.get("/edu/progress").json()
    assert prog["xp"] == 0 and prog["units"][0]["lessons"][0]["unlocked"]
    assert not prog["units"][0]["lessons"][1]["unlocked"]

    assert client.get("/stocks/status").json()["source"] == "public_data"
    stock = client.get("/stocks/005930").json()
    assert stock["price"] == 79600 and stock["source"] == "public_data"
    bars = client.get("/stocks/005930/daily?limit=5").json()
    assert len(bars) == 2 and bars[-1]["source"] == "public_data"
    fundamentals = client.get("/stocks/005930/fundamentals").json()
    assert fundamentals["source"] == "public_data"
    assert fundamentals["high_52w"] == 80000 and fundamentals["low_52w"] == 78000
    assert fundamentals["per"] is None and fundamentals["pbr"] is None

    assert client.post("/edu/lessons/u1-l2/complete", json={"correct": 3, "total": 3}).status_code == 409
    r = client.post("/edu/lessons/u1-l1/complete", json={"correct": 3, "total": 3}).json()
    assert r["xp"] == 15 and r["streak"] == 1
    assert client.post("/edu/lessons/u1-l1/complete", json={"correct": 9, "total": 3}).status_code == 422
    assert client.post("/edu/lessons/zzz/complete", json={"correct": 1, "total": 1}).status_code == 404

    asyncio.run(save_tick(fake_redis, make_tick("005930", "삼성전자", 70000, 100, 500, 500)))
    acc = client.get("/edu/account").json()
    assert acc["cash"] == account.INITIAL_CASH
    res = client.post("/edu/account/orders", json={"symbol": "005930", "side": "buy", "quantity": 10}).json()
    position = res["account"]["positions"][0]
    assert position["quantity"] == 10 and res["badges"] == ["first_trade"]
    assert res["price"] == 79600 and res["price_source"] == "public_data"
    assert position["price_source"] == "public_data" and position["price_date"] == "2024-01-02"
    portfolio = client.get("/edu/account/portfolio").json()
    assert portfolio["position_count"] == 1
    assert portfolio["stocks"][0]["symbol"] == "005930"
    assert portfolio["sectors"][0]["sector"] == "전기·전자"
    assert len(portfolio["performance"]) == 3
    assert portfolio["benchmark"]["source"] == "kis"
    bad = client.post("/edu/account/orders", json={"symbol": "005930", "side": "sell", "quantity": 99})
    assert bad.status_code == 422 and "보유 수량" in bad.json()["detail"]
    assert client.post("/edu/account/reset").json()["positions"] == []


def test_price_alert_api_and_one_time_trigger(client):
    assert client.get("/price-alerts").status_code == 401
    login(client)
    created = client.post(
        "/price-alerts",
        json={"symbol": "005930", "name": "삼성전자", "direction": "above", "target_price": 80000},
    )
    assert created.status_code == 201
    alert_id = created.json()["id"]
    assert client.get("/price-alerts?symbol=005930&active=true").json()[0]["id"] == alert_id

    with db.new_session() as s:
        assert price_alert_service.check_tick(s, {"symbol": "005930", "price": 79900}) == []
        (event,) = price_alert_service.check_tick(s, {"symbol": "005930", "price": 80100})
        assert event["type"] == "price_alert" and event["user_id"] == 1
        assert "80,000원 이상" in event["message"]
        assert price_alert_service.check_tick(s, {"symbol": "005930", "price": 90000}) == []

    assert client.get("/price-alerts?symbol=005930&active=true").json() == []
    assert client.delete(f"/price-alerts/{alert_id}").status_code == 204


def test_trade_history_filters_and_csv(client):
    assert client.get("/edu/account/trades").status_code == 401
    login(client)
    with db.new_session() as s:
        sid = _make_strategy(s, "자동 RSI")
        account.place_order(s, 1, "005930", "buy", 2, 70000)
        account.place_order(s, 1, "005930", "buy", 1, 71000, strategy_id=sid)
        account.place_order(s, 1, "005930", "sell", 1, 72000, strategy_id=sid)

    manual = client.get("/edu/account/trades?source=manual&side=buy&symbol=005930").json()
    assert len(manual) == 1
    assert manual[0]["strategy_id"] is None and manual[0]["side"] == "buy"

    automatic = client.get("/edu/account/trades?source=auto").json()
    assert len(automatic) == 2
    assert {row["strategy_name"] for row in automatic} == {"자동 RSI"}
    assert client.get("/edu/account/trades?start=2025-02-01&end=2025-01-01").status_code == 422

    exported = client.get("/edu/account/trades/export.csv?source=auto&side=sell")
    assert exported.status_code == 200
    assert exported.headers["content-type"].startswith("text/csv")
    assert exported.content.startswith(b"\xef\xbb\xbf")
    text = exported.content.decode("utf-8-sig")
    assert "거래일시,종목코드,종목명" in text
    assert "005930" in text and "매도" in text and "자동 RSI" in text


# ---------- 직접 주문 / 자동매매 구분, 전략별 통계 ----------
def _make_strategy(s, name="RSI 매수") -> int:
    from app.strategy.models import Strategy

    st = Strategy(user_id=1, name=name, symbol="005930", side="buy", conditions=[], quantity=1)
    s.add(st)
    s.commit()
    return st.id


def test_trades_show_source_and_strategy_stats(sqlite_db):
    with db.new_session() as s:
        sid = _make_strategy(s)
        account.place_order(s, 1, "005930", "buy", 10, 70000)  # 직접
        account.place_order(s, 1, "005930", "buy", 5, 70000, strategy_id=sid)
        account.place_order(s, 1, "005930", "sell", 2, 80000, strategy_id=sid)  # 수익
        account.place_order(s, 1, "005930", "sell", 2, 60000, strategy_id=sid)  # 손실
        account.place_order(s, 1, "005930", "sell", 1, 90000)  # 직접, 수익

        snap = account.snapshot(s, 1, {})
        latest, auto = snap["trades"][0], snap["trades"][1]
        assert latest["strategy_id"] is None and latest["strategy_name"] is None
        assert auto["strategy_id"] == sid and auto["strategy_name"] == "RSI 매수"

        manual, rsi = snap["strategy_stats"]  # 직접 주문이 맨 앞
        assert manual == {
            "strategy_id": None, "name": "직접 주문", "auto": False, "trades": 2, "buys": 1, "sells": 1,
            "wins": 1, "realized_pnl": manual["realized_pnl"], "win_rate": 100.0,
        }
        assert rsi["name"] == "RSI 매수" and rsi["auto"] is True
        assert (rsi["trades"], rsi["buys"], rsi["sells"], rsi["wins"], rsi["win_rate"]) == (3, 1, 2, 1, 50.0)
        assert manual["realized_pnl"] + rsi["realized_pnl"] == snap["realized_pnl"]


def test_stats_keep_deleted_strategy_and_empty(sqlite_db):
    from app.strategy.models import Strategy

    with db.new_session() as s:
        assert account.snapshot(s, 1, {})["strategy_stats"] == []
        sid = _make_strategy(s)
        account.place_order(s, 1, "005930", "buy", 1, 70000, strategy_id=sid)
        s.delete(s.get(Strategy, sid))
        s.commit()
        snap = account.snapshot(s, 1, {})
        assert snap["trades"][0]["strategy_name"] == "삭제된 전략"
        (row,) = snap["strategy_stats"]
        assert row["name"] == "삭제된 전략" and row["win_rate"] is None  # 매도 없음


def test_reset_clears_paper_orders_but_keeps_strategies(sqlite_db):
    """초기화하면 자동매매 모의 주문 내역도 지운다 (전략과 다른 사용자 주문은 그대로)"""
    from app.strategy.broker import PaperBroker
    from app.strategy.models import Order, Strategy

    with db.new_session() as s:
        sid = _make_strategy(s)
        PaperBroker().place(s, s.get(Strategy, sid), 70000, {})
        s.add(Order(user_id=2, strategy_name="남의 전략", symbol="005930", side="buy", quantity=1, price=1))
        s.commit()

        account.reset(s, 1)
        assert s.query(Order).filter_by(user_id=1).count() == 0
        assert s.query(Order).filter_by(user_id=2).count() == 1
        assert s.get(Strategy, sid) is not None
        assert account.snapshot(s, 1, {})["strategy_stats"] == []
