"""시세 수집기 (collector 컨테이너)

시세 소스에서 데이터를 받아 Kafka 토픽(stock.price)으로 보낸다.
- mock: 가상 시세 1초마다
- kis_replay: 한국투자 실제 과거 1분봉을 5초마다 재생
- kiwoom: 팀 키로 실시간 WebSocket 구독 (구독 종목은 Redis를 보고 동적으로 맞춤)
실행: python -m app.market.collector
"""

import asyncio
import json
import logging

from aiokafka import AIOKafkaProducer
from aiokafka.errors import KafkaConnectionError, KafkaError

from app.core.config import settings
from app.market.sources import create_source

logging.basicConfig(level=logging.INFO, format="%(asctime)s [collector] %(message)s")
log = logging.getLogger(__name__)


async def start_producer() -> AIOKafkaProducer:
    """Kafka가 뜰 때까지 재시도하며 Producer를 연결한다."""
    while True:
        producer = AIOKafkaProducer(
            bootstrap_servers=settings.kafka_bootstrap_servers,
            value_serializer=lambda v: json.dumps(v, ensure_ascii=False).encode(),
            key_serializer=lambda k: k.encode(),
        )
        try:
            await producer.start()
            log.info("Kafka 연결 성공: %s", settings.kafka_bootstrap_servers)
            return producer
        except KafkaConnectionError:
            await producer.stop()
            log.info("Kafka 연결 대기 중...")
            await asyncio.sleep(3)


async def send(producer, tick: dict) -> bool:
    """시세 한 건 보내기. Kafka가 잠깐 안 되면 그 시세는 버린다 (실시간 시세라 늦게 보내도 쓸모가 없다)"""
    try:
        await producer.send(settings.price_topic, tick, key=tick["symbol"])
        return True
    except KafkaError as e:
        log.warning("Kafka 전송 실패, 시세 버림 (%s): %s", tick.get("symbol"), e)
        return False


async def run() -> None:
    import redis.asyncio as aioredis

    from app.kiwoom import platform

    r = aioredis.from_url(settings.redis_url, decode_responses=True)
    source = create_source(settings.market_source, redis=r)
    producer = await start_producer()
    try:
        if hasattr(source, "stream"):  # 키움: 실시간 WebSocket
            async for ticks in source.stream():
                for tick in ticks:
                    await send(producer, tick)
        else:  # 모의 시세: 1초마다 생성
            while True:
                for tick in source.next_ticks():
                    await send(producer, tick)
                await asyncio.sleep(settings.tick_interval_sec)
    finally:
        await producer.stop()
        if hasattr(source, "close"):
            await source.close()
        await platform.close_team_client()
        await r.aclose()


if __name__ == "__main__":
    asyncio.run(run())
