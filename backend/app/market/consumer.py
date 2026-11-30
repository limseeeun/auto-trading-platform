"""Kafka Consumer → Redis 캐싱 (backend 컨테이너 안에서 백그라운드로 실행)

장애 대응
- Kafka가 끊기면 3초마다 다시 연결한다 (그동안 시세가 멈춘다. 화면은 /health/deps의 price_feed로 알 수 있다)
- Redis가 안 되면 그 시세는 버리고 다음 시세를 받는다 (consumer를 다시 시작하지 않음)
- 장애가 풀린 뒤 밀려 있던 오래된 시세로는 자동매매 주문을 내지 않는다 (STALE_TICK_SEC보다 오래된 시세)
"""

import asyncio
import json
import logging
import time
from datetime import datetime

from aiokafka import AIOKafkaConsumer
from aiokafka.errors import KafkaConnectionError
from redis.exceptions import RedisError

from app.core.config import settings
from app.market.cache import save_tick
from app.strategy.engine import on_tick

log = logging.getLogger("uvicorn.error")

STALE_TICK_SEC = 10.0
_last_redis_warning = 0.0


def tick_age(tick: dict, now: float | None = None) -> float | None:
    """시세가 만들어진 뒤 지난 초. timestamp가 없거나 읽을 수 없으면 None"""
    try:
        made = datetime.fromisoformat(str(tick["timestamp"]).replace("Z", "+00:00")).timestamp()
    except (KeyError, ValueError):
        return None
    return (now if now is not None else time.time()) - made


async def handle_tick(r, tick: dict, now: float | None = None) -> str:
    """시세 하나 처리 → "ok" | "redis_error" | "stale" (캐시만 하고 전략은 평가하지 않음)"""
    global _last_redis_warning
    try:
        await save_tick(r, tick)
    except RedisError as e:
        if time.monotonic() - _last_redis_warning > 30:  # 로그가 쏟아지지 않게 30초에 한 번
            log.warning("Redis 오류로 시세를 저장하지 못함 (계속 받는 중): %s", e)
            _last_redis_warning = time.monotonic()
        return "redis_error"
    age = tick_age(tick, now)
    if age is not None and age > STALE_TICK_SEC:
        return "stale"
    if settings.enable_engine:
        try:
            await on_tick(r, tick)  # 자동매매 전략 평가
        except RedisError as e:
            log.warning("Redis 오류로 전략 평가를 건너뜀: %s", e)
            return "redis_error"
    return "ok"


async def consume_forever(r) -> None:
    while True:
        consumer = AIOKafkaConsumer(
            settings.price_topic,
            bootstrap_servers=settings.kafka_bootstrap_servers,
            group_id="backend-price-cache",
            value_deserializer=lambda v: json.loads(v.decode()),
            auto_offset_reset="latest",
        )
        try:
            await consumer.start()
            log.info("Kafka Consumer 시작: %s", settings.price_topic)
            async for msg in consumer:
                await handle_tick(r, msg.value)
        except KafkaConnectionError:
            log.info("Kafka 연결 대기 중...")
            await asyncio.sleep(3)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - 어떤 오류든 로그 남기고 재시작
            log.exception("Consumer 오류, 3초 후 재시작")
            await asyncio.sleep(3)
        finally:
            await consumer.stop()
