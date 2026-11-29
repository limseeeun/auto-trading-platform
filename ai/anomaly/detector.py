"""실시간 이상탐지기: 규칙 신호 + AI 모델(LOF)을 점수로 합쳐 판단 (anomaly/scoring.py)

- 합계 40점 미만은 '관찰'로 세기만 하고 알리지 않는다
- 40점 이상 주의, 60점 이상 경고, 80점 이상 위험
- 같은 종목·같은 주 신호(가장 점수가 큰 신호)는 10분 안에 같거나 낮은 등급이면 다시 알리지 않는다 (더 높아지면 '격상')
"""

import time
from collections import Counter, deque
from datetime import datetime, timezone

from anomaly.features import extract
from anomaly.model import ModelRegistry
from anomaly.rules import PATTERN_TYPES, Bar
from anomaly.scoring import Cooldown, ScoreConfig, grade, signals, tick_seconds

TYPE_KO = {
    "volume_spike": "거래량 급증",
    "price_jump": "가격 급변",
    "orderbook_imbalance": "호가 쏠림",
    "thin_volume_move": "거래량 없는 급등락",
    "closing_move": "장 막판 급등락",
    "wash_trade": "통정매매 의심",
    "spoofing": "허수 호가 의심",
    "model": "AI 이상 패턴",
}


class StreamDetector:
    def __init__(self, registry: ModelRegistry | None = None, cfg: ScoreConfig | None = None, window: int = 300):
        self.registry = registry or ModelRegistry()
        self.cfg = cfg or ScoreConfig()
        self.bars: dict[str, deque] = {}
        self.window = window
        self.cooldown = Cooldown(self.cfg.cooldown_sec)
        self.stats: Counter = Counter()  # 관찰·묶음·등급별 경보 수

    def process(self, tick: dict) -> dict | None:
        """시세 1건 처리. 알릴 만한 이상이면 경보 dict, 아니면 None"""
        symbol = tick["symbol"]
        bars = self.bars.setdefault(symbol, deque(maxlen=self.window))
        bars.append(
            Bar(tick["timestamp"], tick["price"], tick["volume"], tick.get("bid_size", 0), tick.get("ask_size", 0),
                tick.get("market_timestamp", ""))
        )
        bar_list = list(bars)

        model_hit = None
        x = extract(bar_list)
        if x is not None:
            model_hit = self.registry.get(symbol).update(x)

        found = signals(bar_list, model_hit, self.cfg)
        if not found:
            return None
        score = min(100, sum(s.points for s in found))
        level, label = grade(score, self.cfg)
        if level == "observe":
            self.stats["observe"] += 1
            return None
        found.sort(key=lambda s: -s.points)
        key = f"{symbol}:{found[0].kind}"  # 같은 종목·같은 주 신호끼리 묶는다 (다른 종류의 이상은 따로 알림)
        ok, escalated = self.cooldown.allow(key, tick_seconds(bar_list[-1], time.monotonic()), level)
        if not ok:
            self.stats["merged"] += 1
            return None
        self.stats[level] += 1

        title = ", ".join(dict.fromkeys(TYPE_KO.get(s.kind, s.kind) for s in found))
        name = tick.get("name", symbol)
        return {
            "type": "anomaly",
            "level": level,  # caution | warning | danger
            "level_label": label,  # 주의 | 경고 | 위험
            "score": score,
            "escalated": escalated,  # 10분 안에 이미 알린 종목인데 등급이 올라감
            "pattern": any(s.kind in PATTERN_TYPES for s in found),  # 세력 패턴 의심 (교육용, 불공정거래 단정 아님)
            "symbol": symbol,
            "name": name,
            "price": tick["price"],
            "message": f"[이상거래 {label}{' 격상' if escalated else ''}] {name} {title} ({score}점)",
            "reasons": [
                {"method": s.method, "type": s.kind, "value": s.value, "points": s.points, "message": s.message}
                for s in found
            ],
            "tick_time": tick["timestamp"],
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
