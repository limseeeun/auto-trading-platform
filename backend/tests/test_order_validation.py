"""주문 검증: 상한가·하한가, 장 운영 시간, 중복 주문 방지 (가상계좌)"""

from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from app.core import idempotency
from app.core.errors import ApiError
from app.history.public_data import PublicStockClient
from app.kiwoom.client import KST
from app.main import app
from app.market import limits, session
from tests.conftest import login


# ---------- 상한가·하한가 ----------
@pytest.mark.parametrize(
    ("base", "lower", "upper"),
    [
        (72_000, 50_400, 93_600),  # 명세 예시
        (10_000, 7_000, 13_000),
        (1_000, 700, 1_300),  # 2,000원 미만은 1원 단위
        (3_333, 2_335, 4_330),  # 하한 2,333.1 → 5원 단위 올림, 상한 4,332.9 → 5원 단위 내림
        (155_000, 108_500, 201_500),  # 상한가는 201,500 (200,000원 이상은 500원 단위)
    ],
)
def test_price_limits(base, lower, upper):
    assert limits.price_limits(base) == (lower, upper)


def test_price_limits_use_observed_tick_and_unknown_base():
    assert limits.price_limits(31_875, tick=25) == (22_325, 41_425)
    assert limits.price_limits(None) is None and limits.price_limits(0) is None


def test_violation_codes():
    rng = (50_400, 93_600)
    assert limits.violation(93_600, rng) is None and limits.violation(50_400, rng) is None
    assert limits.violation(93_700, rng)[0] == "PRICE_ABOVE_UPPER_LIMIT"
    assert limits.violation(50_300, rng)[2] == {"lower_limit": 50_400}
    assert limits.violation(1, None) is None  # 기준가를 모르면 검사하지 않음


def test_clip_book_removes_out_of_range_levels():
    book = {
        "asks": [{"price": 101, "quantity": 1}, {"price": 100, "quantity": 2}],
        "bids": [{"price": 99, "quantity": 3}],
    }
    clipped = limits.clip_book(book, (99, 100))
    assert [a["price"] for a in clipped["asks"]] == [100] and clipped["total_ask"] == 2 and clipped["total_bid"] == 3


# ---------- 장 운영 시간 ----------
def at(month, day, hour, minute=0):
    return datetime(2026, month, day, hour, minute, tzinfo=KST)


@pytest.mark.parametrize(
    ("now", "status"),
    [
        (at(12, 1, 8, 29), "pre_open"),
        (at(12, 1, 8, 30), "opening_auction"),
        (at(12, 1, 9, 0), "open"),
        (at(12, 1, 15, 19), "open"),
        (at(12, 1, 15, 20), "closing_auction"),
        (at(12, 1, 15, 30), "closed"),
        (at(12, 5, 10), "holiday"),  # 토요일
        (at(12, 25, 10), "holiday"),  # 성탄절
    ],
)
def test_session_status(now, status):
    st = session.status(now)
    assert st["status"] == status
    assert st["accepting_orders"] is (status in ("opening_auction", "open", "closing_auction"))


def test_next_open_skips_weekend_and_holidays():
    assert session.status(at(12, 1, 8))["next_open_at"] == "2026-12-01T09:00:00+09:00"  # 오늘 09:00 전
    assert session.status(at(12, 4, 16))["next_open_at"] == "2026-12-07T09:00:00+09:00"  # 금요일 장 마감 → 월요일
    assert session.status(at(12, 24, 16))["next_open_at"] == "2026-12-28T09:00:00+09:00"  # 25일 휴장 + 주말
    assert session.status(at(12, 5, 10))["opens_at"] is None


def test_extra_holidays_from_settings(monkeypatch):
    monkeypatch.setattr(session.settings, "market_extra_holidays", "2026-12-02")
    assert session.status(at(12, 2, 10))["status"] == "holiday"


def test_closed_message():
    msg = session.closed_message(session.status(at(12, 4, 16)))
    assert msg == "장 마감이라 주문할 수 없어요. 다음 개장: 12월 7일(월) 09:00"


# ---------- 중복 주문 방지 ----------
@pytest.mark.asyncio
async def test_idempotency_replays_and_conflicts(fake_redis):
    calls = []

    async def handler():
        calls.append(1)
        return {"order_id": len(calls)}

    first = await idempotency.run(fake_redis, 1, "t", "k1", {"q": 1}, handler, status_code=201)
    again = await idempotency.run(fake_redis, 1, "t", "k1", {"q": 1}, handler, status_code=201)
    assert len(calls) == 1 and first.status_code == again.status_code == 201
    assert again.body == first.body and again.headers["Idempotent-Replayed"] == "true"
    with pytest.raises(ApiError) as e:
        await idempotency.run(fake_redis, 1, "t", "k1", {"q": 2}, handler)
    assert e.value.code == "IDEMPOTENCY_CONFLICT"
    # 다른 사용자·다른 API는 같은 키라도 따로 처리
    await idempotency.run(fake_redis, 2, "t", "k1", {"q": 1}, handler)
    await idempotency.run(fake_redis, 1, "other", "k1", {"q": 1}, handler)
    assert len(calls) == 3
    # 키가 없으면 매번 처리
    await idempotency.run(fake_redis, 1, "t", None, {"q": 1}, handler)
    assert len(calls) == 4


@pytest.mark.asyncio
async def test_idempotency_in_progress_and_retry_after_error(fake_redis):
    async def fails():
        raise ApiError(422, "X", "실패")

    with pytest.raises(ApiError):
        await idempotency.run(fake_redis, 1, "t", "k", {}, fails)
    ok = await idempotency.run(fake_redis, 1, "t", "k", {}, lambda: _value({"ok": True}))  # 실패한 키는 다시 쓸 수 있다
    assert ok.status_code == 200

    await fake_redis.set("idem:1:t:busy", '{"state": "pending", "hash": "%s"}' % idempotency.fingerprint({}))
    with pytest.raises(ApiError) as e:
        await idempotency.run(fake_redis, 1, "t", "busy", {}, lambda: _value({}))
    assert e.value.code == "ORDER_IN_PROGRESS"


async def _value(v):
    return v


# ---------- 가상계좌 API ----------
@pytest.fixture
def client(sqlite_db, fake_redis, monkeypatch):
    monkeypatch.setattr("app.main.settings.enable_consumer", False)
    monkeypatch.setattr("app.main.settings.public_data_service_key", "test-key")
    monkeypatch.setattr("app.main.aioredis.from_url", lambda *a, **k: fake_redis)

    async def latest(self, symbol, end=None):  # 전일 종가 72,000원 → 오늘 73,000원
        return {"symbol": symbol, "price": 73_000, "change": 1_000, "price_date": "2024-01-02", "source": "public_data"}

    monkeypatch.setattr(PublicStockClient, "latest", latest)
    with TestClient(app) as c:
        login(c)
        yield c


def test_edu_orderbook_has_limits(client):
    book = client.get("/edu/orderbook/005930").json()
    assert (book["base_price"], book["lower_limit"], book["upper_limit"]) == (72_000, 50_400, 93_600)
    assert all(50_400 <= lvl["price"] <= 93_600 for lvl in book["asks"] + book["bids"])


def test_edu_limit_order_outside_limits_rejected(client):
    body = {"symbol": "005930", "side": "buy", "quantity": 1, "order_type": "limit", "price": 93_700}
    res = client.post("/edu/account/orders", json=body)
    assert res.status_code == 422
    assert res.json()["detail"] == {
        "code": "PRICE_ABOVE_UPPER_LIMIT",
        "message": "상한가(93,600원)보다 높게 주문할 수 없어요",
        "upper_limit": 93_600,
    }
    body = {**body, "side": "sell", "price": 50_300}
    assert client.post("/edu/account/orders", json=body).json()["detail"]["code"] == "PRICE_BELOW_LOWER_LIMIT"
    # 기존 에러는 문자열 그대로
    body = {**body, "side": "buy", "price": 70_050}
    assert isinstance(client.post("/edu/account/orders", json=body).json()["detail"], str)


def test_edu_order_is_idempotent(client):
    body = {"symbol": "005930", "side": "buy", "quantity": 1}
    headers = {"Idempotency-Key": "abc-123"}
    first = client.post("/edu/account/orders", json=body, headers=headers)
    again = client.post("/edu/account/orders", json=body, headers=headers)
    assert first.status_code == again.status_code == 200 and again.headers["Idempotent-Replayed"] == "true"
    assert again.json()["trade_id"] == first.json()["trade_id"]
    assert len(client.get("/edu/account").json()["trades"]) == 1  # 한 번만 체결
    conflict = client.post("/edu/account/orders", json={**body, "quantity": 2}, headers=headers)
    assert conflict.status_code == 409 and conflict.json()["detail"]["code"] == "IDEMPOTENCY_CONFLICT"


def test_market_session_api(client, market_open):
    st = client.get("/market/session").json()
    assert st["status"] == "open" and st["practice_always_open"] is True
    market_open["at"] = at(12, 1, 20)
    assert client.get("/market/session").json()["status"] == "closed"
    # 가상계좌는 장이 닫혀도 주문할 수 있다
    res = client.post("/edu/account/orders", json={"symbol": "005930", "side": "buy", "quantity": 1})
    assert res.status_code == 200
