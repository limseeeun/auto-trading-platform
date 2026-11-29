"""세력 패턴 의심 규칙 (거래량 없는 급등락, 장 막판 급등락, 통정매매 의심, 허수 호가 의심)"""

from anomaly.detector import StreamDetector
from anomaly.rules import Bar, RuleConfig, detect
from anomaly.synthetic import generate


def types(bars, cfg=None):
    return [a.type for a in detect(bars, cfg)]


def base(n=20, price=10000, vol=100, bid=500, ask=500):
    return [Bar(f"t{i}", price, vol, bid, ask) for i in range(n)]


def test_normal_market_has_no_pattern_alerts():
    bars = [b for b, label, _ in generate(3000, seed=3, anomaly_rate=0)]
    found = [a for a in detect(bars) if a.type in ("closing_move", "wash_trade", "spoofing", "thin_volume_move")]
    assert found == []


def test_thin_volume_jump():
    bars = base() + [Bar("jump", 10250, 30, 500, 500)]  # +2.5%, 거래량은 평균의 0.3배
    hit = [a for a in detect(bars) if a.type == "thin_volume_move"]
    assert hit and hit[0].value == 2.5 and "급등" in hit[0].message
    # 거래량이 충분하면 거래량 없는 급등이 아니다
    assert "thin_volume_move" not in types(base() + [Bar("jump", 10250, 120, 500, 500)])


def test_closing_move_only_after_1500_and_once():
    day = "2026-11-20T{}:00+09:00"
    bars = [Bar(day.format(f"14:{m:02d}"), 10000, 100) for m in range(40, 60)]
    bars += [Bar(day.format(hm), p, 100) for hm, p in (("15:05", 10100), ("15:20", 10250), ("15:30", 10300))]
    hits = [a for a in detect(bars) if a.type == "closing_move"]
    assert len(hits) == 1 and hits[0].timestamp.endswith("15:20:00+09:00") and hits[0].value == 2.5
    # 같은 움직임이라도 오전이면 장 막판이 아니다
    morning = [Bar(f"2026-11-20T10:{m:02d}:00+09:00", 10000, 100) for m in range(20)] + [
        Bar("2026-11-20T10:21:00+09:00", 10300, 100)
    ]
    assert "closing_move" not in types(morning)


def test_closing_move_uses_market_time_for_replay_ticks():
    # 재생 시세는 timestamp가 지금 시각이고, market_time이 실제 장 시각
    bars = [Bar("2026-11-29T01:00:00+00:00", 10000, 100, market_time=f"2026-11-19T14:5{m}:00") for m in range(5)]
    bars.append(Bar("2026-11-29T01:00:05+00:00", 9750, 100, market_time="2026-11-19T15:25:00"))
    hit = [a for a in detect(bars) if a.type == "closing_move"]
    assert hit and hit[0].value == -2.5 and "급락" in hit[0].message


def test_wash_trade_repeated_similar_volume_without_price_move():
    bars = base(25)
    for k in range(3):
        bars.append(Bar(f"w{k}", 10000, 400 + k * 10, 500, 500))  # 평균의 4배, 가격 그대로, 규모 비슷
        bars.append(Bar(f"n{k}", 10000, 100, 500, 500))
    hits = [a for a in detect(bars) if a.type == "wash_trade"]
    assert len(hits) == 1 and hits[0].value == 3 and "통정매매" in hits[0].message


def test_big_volume_with_price_move_is_not_wash_trade():
    bars = base(25)
    for k in range(3):
        bars.append(Bar(f"w{k}", 10000 + (k + 1) * 100, 400, 500, 500))  # 대량 거래와 함께 가격이 오름
    assert "wash_trade" not in types(bars)


def test_spoofing_wall_disappears_without_fills():
    bars = base(25)
    bars.append(Bar("wall", 10000, 100, 4000, 500))  # 매수 잔량 8배
    bars.append(Bar("still", 10000, 100, 4000, 500))
    bars.append(Bar("gone", 10000, 100, 500, 500))  # 거래 없이 사라짐
    hits = [a for a in detect(bars) if a.type == "spoofing"]
    assert len(hits) == 1 and hits[0].timestamp == "gone" and "매수" in hits[0].message


def test_wall_eaten_by_trades_is_not_spoofing():
    bars = base(25)
    bars.append(Bar("wall", 10000, 100, 500, 4000))
    bars.append(Bar("eaten", 10000, 3500, 500, 500))  # 매도벽이 대량 체결로 소진
    assert "spoofing" not in types(bars)


def test_stream_detector_marks_pattern_alert():
    det = StreamDetector()
    tick = {"symbol": "005930", "name": "삼성전자", "volume": 100, "bid_size": 500, "ask_size": 500}
    for i in range(20):
        det.process({**tick, "timestamp": f"t{i}", "price": 10000})
    alert = det.process({**tick, "timestamp": "jump", "price": 10250, "volume": 20})
    assert alert and alert["pattern"] and alert["level"] == "caution" and alert["score"] == 40
    assert "거래량 없는 급등락" in alert["message"] and alert["level_label"] == "주의"


def test_detect_api_daily_bars_use_price_threshold(monkeypatch):
    from fastapi.testclient import TestClient

    from service import app

    monkeypatch.setenv("ENABLE_STREAM", "false")
    bars = [{"timestamp": f"2024-04-{d:02d}", "price": 100, "volume": 100} for d in range(1, 21)]
    bars.append({"timestamp": "2024-04-22", "price": 103, "volume": 20})  # 일봉 +3%: 5% 기준이면 경보 아님
    res = TestClient(app).post("/detect", json={"bars": bars, "price_change_pct": 5.0}).json()
    assert res["count"] == 0
    cfg_hit = TestClient(app).post("/detect", json={"bars": bars, "price_change_pct": 2.5}).json()
    assert {a["type"] for a in cfg_hit["anomalies"]} == {"price_jump", "thin_volume_move"}
    off = TestClient(app).post("/detect", json={"bars": bars, "price_change_pct": 2.5, "patterns": False}).json()
    assert {a["type"] for a in off["anomalies"]} == {"price_jump"}


def test_rule_config_is_tunable():
    bars = base() + [Bar("jump", 10150, 30, 500, 500)]  # +1.5%
    assert "thin_volume_move" not in types(bars)
    assert "thin_volume_move" in types(bars, RuleConfig(thin_move_pct=1.0))
