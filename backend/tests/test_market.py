import fakeredis
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.market.cache import MAX_TICKS, get_latest, get_ticks, save_tick
from app.market.sources import DEFAULT_SYMBOLS, KisReplaySource, MockSource, create_source

REQUIRED_FIELDS = {"symbol", "name", "price", "volume", "bid_size", "ask_size", "timestamp"}


def test_mock_source_generates_tick_for_every_symbol():
    ticks = MockSource(seed=1).next_ticks()
    assert {t["symbol"] for t in ticks} == set(DEFAULT_SYMBOLS)
    for t in ticks:
        assert REQUIRED_FIELDS <= t.keys()
        assert t["price"] > 0 and t["volume"] > 0


def test_mock_source_injects_anomalies():
    src = MockSource(anomaly_rate=1.0, seed=7)
    ticks = [t for _ in range(20) for t in src.next_ticks()]
    assert max(t["volume"] for t in ticks) >= 250  # 거래량 급증 이벤트 포함


def test_mock_source_pattern_scenes():
    """세력 패턴 장면: 대량 호가가 3틱 유지되다 사라지거나, 가격 그대로 비슷한 대량 거래가 3번 반복"""
    src = MockSource(symbols={"005930": ("삼성전자", 70000)}, anomaly_rate=0, seed=2, pattern_rate=1.0)
    ticks = [src.next_ticks()[0] for _ in range(5)]
    walls = [max(t["bid_size"], t["ask_size"]) >= 2800 for t in ticks]
    washes = [t["volume"] >= 350 for t in ticks]
    assert walls[:4] == [True, True, True, False] or washes == [True, False, True, False, True]
    assert max(t["price"] for t in ticks) / min(t["price"] for t in ticks) < 1.01  # 가격은 거의 그대로


def test_mock_source_without_patterns_is_unchanged():
    a = MockSource(seed=5, pattern_rate=0).next_ticks()
    b = MockSource(seed=5).next_ticks()
    assert [t["price"] for t in a] == [t["price"] for t in b]


def test_unknown_source():
    with pytest.raises(ValueError):
        create_source("nope")


@pytest.mark.asyncio
async def test_kis_replay_source_emits_real_bars_in_order():
    class FakeClient:
        enabled = True

        async def minutes(self, symbol):
            return [
                {"timestamp": "2026-11-18T09:00:00", "price_date": "2026-11-18", "price": 100, "volume": 10},
                {"timestamp": "2026-11-18T09:01:00", "price_date": "2026-11-18", "price": 110, "volume": 20},
            ]

        async def close(self):
            pass

    source = KisReplaySource(FakeClient(), {"005930": ("삼성전자", 0)}, interval=0, request_delay=0)
    stream = source.stream()
    first = await anext(stream)
    second = await anext(stream)
    await stream.aclose()

    assert first[0]["price"] == 100
    assert second[0]["price"] == 110
    assert first[0]["source"] == "kis_replay"
    assert first[0]["market_timestamp"] == "2026-11-18T09:00:00"


@pytest.mark.asyncio
async def test_cache_save_and_read():
    r = fakeredis.FakeAsyncRedis(decode_responses=True)
    src = MockSource(seed=3)
    for _ in range(5):
        for t in src.next_ticks():
            await save_tick(r, t)

    latest = await get_latest(r)
    assert len(latest) == len(DEFAULT_SYMBOLS)

    ticks = await get_ticks(r, "005930", limit=3)
    assert len(ticks) == 3
    assert ticks[0]["timestamp"] <= ticks[-1]["timestamp"]  # 오래된 → 최신 순


@pytest.mark.asyncio
async def test_cache_keeps_only_recent_ticks():
    r = fakeredis.FakeAsyncRedis(decode_responses=True)
    src = MockSource(symbols={"005930": ("삼성전자", 70000)}, seed=4)
    for _ in range(MAX_TICKS + 20):
        await save_tick(r, src.next_ticks()[0])
    assert len(await get_ticks(r, "005930", limit=1000)) == MAX_TICKS


@pytest.mark.asyncio
async def test_cache_clears_chart_when_price_source_changes():
    r = fakeredis.FakeAsyncRedis(decode_responses=True)
    mock = MockSource(symbols={"005930": ("삼성전자", 70000)}, seed=4).next_ticks()[0]
    mock["source"] = "mock"
    await save_tick(r, mock)
    await save_tick(r, {**mock, "price": 190000, "source": "kis_replay"})

    rows = await get_ticks(r, "005930", limit=10)
    assert len(rows) == 1
    assert rows[0]["price"] == 190000
    assert rows[0]["source"] == "kis_replay"


def test_market_api(monkeypatch, sqlite_db):
    monkeypatch.setattr("app.main.settings.enable_consumer", False)
    fake = fakeredis.FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr("app.main.aioredis.from_url", lambda *a, **k: fake)

    with TestClient(app) as client:
        assert client.get("/market/prices").json() == []
