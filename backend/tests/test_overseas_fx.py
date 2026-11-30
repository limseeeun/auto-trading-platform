"""해외주식 가상계좌 환율 반영: 매매 당시 환율, 원화 환산, 주가·환율 손익 분리"""

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text

from app import db
from app.main import app
from app.overseas import account, fx
from tests.conftest import login


# ---------- 환율 조회 ----------
@pytest.fixture
def fresh_rate_cache():
    fx.reset_cache()
    yield
    fx.reset_cache()


@pytest.mark.asyncio
async def test_rate_is_cached_and_survives_a_failed_refresh(fresh_rate_cache, monkeypatch):
    calls = {"n": 0, "fail": False}

    async def fetch():
        calls["n"] += 1
        if calls["fail"]:
            raise httpx.ConnectError("환율 서버 응답 없음")
        return 1400.5, "2026-11-30"

    monkeypatch.setattr(fx, "_fetch", fetch)
    assert await fx.usd_krw_rate() == (1400.5, "2026-11-30")
    assert await fx.usd_krw_rate() == (1400.5, "2026-11-30")
    assert calls["n"] == 1  # 10분 안에는 다시 조회하지 않는다

    calls["fail"] = True
    fx._cache["expires"] = 0  # 보관 시간이 지난 뒤 조회 실패
    assert await fx.usd_krw_rate() == (1400.5, "2026-11-30")  # 마지막으로 받은 환율을 계속 쓴다
    assert await fx.usd_krw_rate() == (1400.5, "2026-11-30")
    assert calls["n"] == 2  # 실패 직후에는 바로 다시 조회하지 않는다


@pytest.mark.asyncio
async def test_rate_is_none_when_never_fetched(fresh_rate_cache, monkeypatch):
    async def fetch():
        raise httpx.ConnectError("환율 서버 응답 없음")

    monkeypatch.setattr(fx, "_fetch", fetch)
    assert await fx.usd_krw_rate() == (None, None)


def test_to_krw_rounds_to_won():
    assert fx.to_krw(10_000, 1400.0) == 140_000  # $100
    assert fx.to_krw(1, 1399.5) == 14  # 1센트
    assert fx.to_krw(10_000, None) is None


# ---------- 계좌 계산 ----------
def test_trade_records_rate_and_position_splits_price_and_fx_profit(sqlite_db):
    with db.new_session() as session:
        bought = account.trade_out(account.place_order(session, 1, "AAPL", "buy", 10, 100.0, fx_rate=1300.0))
        assert bought["fx_rate"] == 1300.0 and bought["amount_krw"] == 1_300_000
        assert bought["realized_pnl_krw"] is None

        # 주가 $100 → $110, 환율 1,300원 → 1,400원
        snap = account.snapshot(session, 1, {"AAPL": {"price": 110.0}}, 1400.0, "2026-11-30")
        position = snap["positions"][0]
        assert position["avg_fx_rate"] == 1300.0
        assert position["cost_krw"] == 1_300_000 and position["value_krw"] == 1_540_000
        assert position["profit_krw"] == 240_000
        assert position["price_profit_krw"] == 140_000  # 달러 수익 $100을 현재 환율로
        assert position["fx_profit_krw"] == 100_000  # 매입금액 $1,000 × 환율 상승 100원
        assert position["price_profit_krw"] + position["fx_profit_krw"] == position["profit_krw"]

        summary = snap["fx"]
        assert summary["usd_krw"] == 1400.0 and summary["rate_date"] == "2026-11-30"
        assert summary["base_rate"] == 1300.0 and summary["initial_cash_krw"] == 130_000_000
        assert summary["total_assets_krw"] == 140_136_500  # $100,097.50 × 1,400원
        assert summary["cash_krw"] + summary["stock_value_krw"] == summary["total_assets_krw"]
        assert summary["profit_krw"] == 10_136_500 and summary["profit_rate_krw"] == 7.8
        assert summary["price_profit_krw"] == 136_500  # 달러 손익 $97.50 (수수료 포함)
        assert summary["fx_profit_krw"] == 10_000_000  # 시작 자금 $100,000 × 환율 상승 100원
        assert summary["price_profit_krw"] + summary["fx_profit_krw"] == summary["profit_krw"]
        # 달러 기준 값은 그대로
        assert snap["total_assets"] == 100_097.5 and position["profit"] == 100.0


def test_buy_rate_is_averaged_by_dollar_amount(sqlite_db):
    with db.new_session() as session:
        account.place_order(session, 1, "AAPL", "buy", 10, 100.0, fx_rate=1300.0)  # 130만원
        account.place_order(session, 1, "AAPL", "buy", 10, 200.0, fx_rate=1450.0)  # 290만원
        position = account.snapshot(session, 1, {"AAPL": {"price": 150.0}}, 1400.0)["positions"][0]
        assert position["avg_price"] == 150.0 and position["avg_fx_rate"] == 1400.0
        assert position["cost_krw"] == 4_200_000  # 두 번 매수한 원화 금액의 합
        assert position["profit_krw"] == 0 and position["fx_profit_krw"] == 0


def test_sell_records_realized_profit_in_won(sqlite_db):
    with db.new_session() as session:
        account.place_order(session, 1, "AAPL", "buy", 10, 100.0, fx_rate=1300.0)
        sold = account.trade_out(account.place_order(session, 1, "AAPL", "sell", 4, 110.0, fx_rate=1400.0))
        assert sold["realized_pnl"] == 38.9
        # 받은 돈 ($440 - 수수료 $1.10) × 1,400원 - 들인 돈 $400 × 1,300원
        assert sold["realized_pnl_krw"] == 94_460
        assert sold["fx_rate"] == 1400.0 and sold["amount_krw"] == 616_000
        # 남은 수량의 매수 환율은 그대로
        assert account.snapshot(session, 1, {}, 1400.0)["positions"][0]["avg_fx_rate"] == 1300.0


def test_order_without_rate_still_fills_and_leaves_won_values_empty(sqlite_db):
    with db.new_session() as session:
        trade = account.trade_out(account.place_order(session, 1, "AAPL", "buy", 10, 100.0))
        assert trade["price"] == 100.0 and trade["fx_rate"] is None and trade["amount_krw"] is None
        snap = account.snapshot(session, 1, {"AAPL": {"price": 110.0}})
        assert snap["fx"] is None and snap["positions"][0]["profit"] == 100.0
        assert snap["positions"][0]["value_krw"] is None and snap["positions"][0]["fx_profit_krw"] is None


def test_account_made_before_rates_starts_from_first_known_rate(sqlite_db):
    with db.new_session() as session:
        account.place_order(session, 1, "AAPL", "buy", 10, 100.0)  # 환율 기록 전 매수
        snap = account.snapshot(session, 1, {"AAPL": {"price": 110.0}}, 1350.0)
        assert snap["fx"]["base_rate"] == 1350.0 and snap["fx"]["fx_profit_krw"] == 0
        assert snap["positions"][0]["avg_fx_rate"] == 1350.0
        # 그 뒤 환율이 오르면 그만큼 환차익으로 잡힌다
        later = account.snapshot(session, 1, {"AAPL": {"price": 110.0}}, 1400.0)
        assert later["fx"]["base_rate"] == 1350.0 and later["fx"]["fx_profit_krw"] == 5_000_000
        assert later["positions"][0]["fx_profit_krw"] == 50_000


def test_reset_restarts_won_profit_from_current_rate(sqlite_db):
    with db.new_session() as session:
        account.place_order(session, 1, "MSFT", "buy", 2, 500.0, fx_rate=1300.0)
        snap = account.reset(session, 1, 1420.0, "2026-11-30")
        assert snap["fx"]["base_rate"] == 1420.0 and snap["fx"]["profit_krw"] == 0
        assert snap["fx"]["total_assets_krw"] == 142_000_000 and snap["positions"] == []


# ---------- DB ----------
def test_existing_tables_get_rate_columns():
    """환율 컬럼이 없는 기존 DB(pg-data 볼륨)에도 컬럼이 추가된다"""
    db.configure("sqlite+pysqlite:///:memory:")
    try:
        with db.engine.begin() as conn:
            conn.execute(text(
                "CREATE TABLE overseas_accounts (user_id INTEGER PRIMARY KEY, initial_cash_cents BIGINT, "
                "cash_cents BIGINT, created_at DATETIME)"
            ))
            conn.execute(text(
                "CREATE TABLE overseas_positions (id INTEGER PRIMARY KEY, user_id INTEGER, symbol VARCHAR(12), "
                "quantity INTEGER, avg_price_cents BIGINT)"
            ))
            conn.execute(text(
                "CREATE TABLE overseas_trades (id INTEGER PRIMARY KEY, user_id INTEGER, symbol VARCHAR(12), "
                "side VARCHAR(4), quantity INTEGER, price_cents BIGINT, fee_cents BIGINT, "
                "realized_pnl_cents BIGINT, created_at DATETIME)"
            ))
            conn.execute(text(
                "INSERT INTO overseas_accounts (user_id, initial_cash_cents, cash_cents) VALUES (1, 10000000, 9000000)"
            ))
        db.init_db(retries=1)
        columns = {table: {c["name"] for c in inspect(db.engine).get_columns(table)}
                   for table in ("overseas_accounts", "overseas_positions", "overseas_trades")}
        assert "initial_fx_rate" in columns["overseas_accounts"]
        assert "avg_fx_rate" in columns["overseas_positions"]
        assert {"fx_rate", "realized_pnl_krw"} <= columns["overseas_trades"]
        with db.new_session() as session:  # 기존 계좌는 그대로 남고 환율만 비어 있다
            assert account.snapshot(session, 1, {})["cash"] == 90_000.0
    finally:
        db.Base.metadata.drop_all(db.engine)
        db.engine = None


# ---------- API ----------
@pytest.fixture
def client(sqlite_db, fake_redis, monkeypatch):
    monkeypatch.setattr("app.main.settings.enable_consumer", False)
    monkeypatch.setattr("app.main.aioredis.from_url", lambda *a, **k: fake_redis)
    state = {"rate": (1300.0, "2026-11-27"), "price": 100.0}

    async def rate():
        return state["rate"]

    async def quotes(request, symbols):
        return {symbol: {"price": state["price"]} for symbol in symbols}

    async def meta(symbol):
        return ("Apple", "NAS") if symbol == "AAPL" else None

    monkeypatch.setattr("app.api.overseas.usd_krw_rate", rate)
    monkeypatch.setattr("app.api.overseas._quotes", quotes)
    monkeypatch.setattr("app.api.overseas._meta", meta)
    with TestClient(app) as c:
        login(c)
        c.state = state
        yield c


def test_overseas_api_applies_exchange_rate(client):
    order = client.post("/overseas/orders", json={"symbol": "AAPL", "side": "buy", "quantity": 10})
    assert order.status_code == 201
    assert order.json()["fx_rate"] == 1300.0 and order.json()["amount_krw"] == 1_300_000

    client.state.update(rate=(1400.0, "2026-11-30"), price=110.0)
    wallet = client.get("/overseas/account").json()
    assert wallet["total_assets"] == 100_097.5  # 달러 기준 값은 그대로
    assert wallet["fx"]["usd_krw"] == 1400.0 and wallet["fx"]["rate_date"] == "2026-11-30"
    assert wallet["fx"]["total_assets_krw"] == 140_136_500
    assert wallet["fx"]["price_profit_krw"] == 136_500 and wallet["fx"]["fx_profit_krw"] == 10_000_000
    assert wallet["positions"][0]["fx_profit_krw"] == 100_000
    assert wallet["trades"][0]["fx_rate"] == 1300.0

    reset = client.post("/overseas/account/reset").json()
    assert reset["fx"]["base_rate"] == 1400.0 and reset["fx"]["profit_krw"] == 0


def test_overseas_api_works_without_exchange_rate(client):
    client.state["rate"] = (None, None)
    assert client.post("/overseas/orders", json={"symbol": "AAPL", "side": "buy", "quantity": 1}).status_code == 201
    wallet = client.get("/overseas/account").json()
    assert wallet["fx"] is None and wallet["cash"] == 99_899.75
    assert wallet["trades"][0]["fx_rate"] is None
