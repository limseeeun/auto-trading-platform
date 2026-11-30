"""Kafka·Redis 장애 대응: 시세 consumer, 수집기, 상태 확인"""

import time
from datetime import datetime, timedelta, timezone

import pytest
from aiokafka.errors import KafkaConnectionError
from redis.exceptions import ConnectionError as RedisConnectionError

from app.api import health
from app.market import collector, consumer
from app.market.cache import LAST_TICK_KEY


def tick(seconds_ago: float = 0) -> dict:
    ts = datetime.now(timezone.utc) - timedelta(seconds=seconds_ago)
    return {"symbol": "005930", "price": 70_000, "timestamp": ts.isoformat(), "source": "mock"}


@pytest.mark.asyncio
async def test_handle_tick_ok_and_records_time(fake_redis, monkeypatch):
    seen = []

    async def on_tick(r, t):
        seen.append(t)

    monkeypatch.setattr(consumer, "on_tick", on_tick)
    assert await consumer.handle_tick(fake_redis, tick()) == "ok"
    assert len(seen) == 1 and float(await fake_redis.get(LAST_TICK_KEY)) > time.time() - 5


@pytest.mark.asyncio
async def test_stale_tick_is_cached_but_not_traded(fake_redis, monkeypatch):
    seen = []

    async def on_tick(r, t):
        seen.append(t)

    monkeypatch.setattr(consumer, "on_tick", on_tick)
    assert await consumer.handle_tick(fake_redis, tick(seconds_ago=60)) == "stale"  # 장애 뒤 밀려 온 시세
    assert seen == [] and await fake_redis.hget("price:latest", "005930")


@pytest.mark.asyncio
async def test_redis_error_skips_tick(monkeypatch):
    class Down:
        async def hget(self, *a):
            raise RedisConnectionError("redis down")

    async def on_tick(r, t):
        raise AssertionError("Redis가 안 되면 전략을 평가하지 않는다")

    monkeypatch.setattr(consumer, "on_tick", on_tick)
    assert await consumer.handle_tick(Down(), tick()) == "redis_error"


def test_tick_age():
    assert (
        consumer.tick_age(
            {"timestamp": "2026-12-01T01:00:00+00:00"},
            now=datetime(2026, 12, 1, 1, 0, 30, tzinfo=timezone.utc).timestamp(),
        )
        == 30
    )
    assert consumer.tick_age({}) is None and consumer.tick_age({"timestamp": "bad"}) is None


@pytest.mark.asyncio
async def test_collector_drops_tick_when_kafka_fails():
    class Producer:
        async def send(self, *a, **k):
            raise KafkaConnectionError("kafka down")

    assert await collector.send(Producer(), tick()) is False


def test_price_feed_status(monkeypatch):
    class Fake:
        def __init__(self, value):
            self.value = value

        def get(self, key):
            return self.value

    monkeypatch.setattr(health.redis, "from_url", lambda *a, **k: Fake(str(time.time() - 5)))
    assert health.price_feed()["stale"] is False
    monkeypatch.setattr(health.redis, "from_url", lambda *a, **k: Fake(str(time.time() - 120)))
    assert health.price_feed()["stale"] is True
    monkeypatch.setattr(health.redis, "from_url", lambda *a, **k: Fake(None))
    assert health.price_feed() == {"last_tick_age_sec": None, "stale": True}


@pytest.mark.asyncio
async def test_stock_quotes_survive_redis_down(fake_redis):
    """Redis가 안 돼도 시세 조회가 500으로 터지지 않는다 (가상 시세 없이 빈 결과)"""
    from redis.exceptions import ConnectionError as RedisDown

    from app.stocks.service import StockService

    class Down:
        def __getattr__(self, name):
            async def fail(*a, **k):
                raise RedisDown("redis down")

            return fail

    service = StockService(Down())
    service._master = {"005930": {"code": "005930", "name": "삼성전자"}}
    assert await service.quotes(["005930"]) == {}
