"""점수제 경보: 신호 점수, 종목별 기준, 등급, 관찰, 중복 묶기"""

import random
from datetime import datetime, timedelta, timezone

from anomaly.detector import StreamDetector
from anomaly.model import ModelRegistry
from anomaly.rules import Bar
from anomaly.scoring import Cooldown, ScoreConfig, grade, signals

T0 = datetime(2026, 11, 30, 1, 0, tzinfo=timezone.utc)


def stream(n, sigma=0.002, seed=0, symbol="005930", start=0):
    rng = random.Random(seed)
    price = 10000.0
    for i in range(n):
        price *= 1 + rng.gauss(0, sigma)
        yield {"symbol": symbol, "name": "삼성전자", "price": round(price), "volume": rng.randint(80, 120),
               "bid_size": 500, "ask_size": 500, "timestamp": (T0 + timedelta(seconds=start + i)).isoformat()}


def bars_from(ticks):
    return [Bar(t["timestamp"], t["price"], t["volume"], t["bid_size"], t["ask_size"]) for t in ticks]


def test_grade_levels():
    cfg = ScoreConfig()
    assert [grade(s, cfg)[1] for s in (39, 40, 59, 60, 80, 100)] == ["관찰", "주의", "주의", "경고", "위험", "위험"]


def test_price_uses_symbol_own_volatility():
    """같은 +1.5%라도 잔잔한 종목에서는 큰 변화, 출렁이는 종목에서는 평소 수준"""
    calm = bars_from(stream(120, sigma=0.001, seed=1))
    wild = bars_from(stream(120, sigma=0.01, seed=1))
    for bars in (calm, wild):
        last = bars[-1]
        bars.append(Bar("x", last.price * 1.015, 100, 500, 500))
    calm_sig = [s for s in signals(calm, None, ScoreConfig()) if s.kind == "price_jump"]
    wild_sig = [s for s in signals(wild, None, ScoreConfig()) if s.kind == "price_jump"]
    assert calm_sig and calm_sig[0].points == 40 and "평소 변동의" in calm_sig[0].message
    assert wild_sig == []


def test_single_weak_signal_is_only_observed():
    det = StreamDetector(ModelRegistry(min_samples=10_000))  # 모델 끄고 규칙만
    ticks = list(stream(60))
    for t in ticks:
        det.process(t)
    before = det.stats["observe"]
    spike = dict(ticks[-1], volume=500, timestamp=(T0 + timedelta(seconds=61)).isoformat())  # 거래량 5배 → 20점
    assert det.process(spike) is None and det.stats["observe"] == before + 1


def test_cooldown_merges_same_symbol_and_escalates():
    cd = Cooldown(600)
    assert cd.allow("005930:price_jump", 0, "caution") == (True, False)
    assert cd.allow("005930:price_jump", 300, "caution") == (False, False)  # 10분 안 같은 등급 → 묶음
    assert cd.allow("005930:price_jump", 400, "danger") == (True, True)  # 더 높아지면 격상
    assert cd.allow("005930:spoofing", 400, "caution") == (True, False)  # 다른 종류는 따로
    assert cd.allow("005930:price_jump", 1100, "caution") == (True, False)  # 10분 지나면 다시


def test_repeated_jumps_alert_once_in_cooldown():
    det = StreamDetector(ModelRegistry(min_samples=10_000))
    ticks = list(stream(60))
    for t in ticks:
        det.process(t)
    price, alerts = ticks[-1]["price"], []
    for k in range(5):  # 1분 간격으로 +5% 급등 5번
        price *= 1.05
        tick = dict(ticks[-1], price=round(price), timestamp=(T0 + timedelta(seconds=120 + 60 * k)).isoformat())
        alerts.append(det.process(tick))
    sent = [a for a in alerts if a]
    assert len(sent) == 1 and sent[0]["level_label"] == "주의" and det.stats["merged"] == 4
    assert sent[0]["reasons"][0]["points"] == 40 and "(40점)" in sent[0]["message"]


def test_alert_stats_api(monkeypatch):
    from fastapi.testclient import TestClient

    from service import app

    monkeypatch.setenv("ENABLE_STREAM", "false")
    res = TestClient(app).get("/alerts/stats").json()
    assert res["levels"] == {"caution": 40, "warning": 60, "danger": 80} and res["cooldown_sec"] == 600
    assert set(res["counts"]) == {"danger", "warning", "caution", "observe", "merged"}
