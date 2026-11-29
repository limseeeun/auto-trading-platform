"""실시간 이상거래 점수제 (경보 소음 줄이기)

예전에는 규칙 하나나 AI 모델 하나만 걸려도 바로 경보를 냈다 (가상 시세 1시간 351건, 1분에 약 6건).
지금은 신호마다 점수를 매겨 합치고, 합계가 기준을 넘을 때만 경보를 낸다.

1) 종목별 기준: 고정 ±3%가 아니라 그 종목의 '평소 변동 폭' 대비 몇 배인지로 본다
   - 가격: 최근 history개 수익률의 평소 흔들림(MAD 기반 표준편차) 대비 z배
   - 거래량: 최근 history개 거래량 중앙값 대비 배수
   (평소 수준을 계산할 만큼 시세가 쌓이기 전에는 고정 기준으로 판단)
2) 점수 합산: 가격 급변 25~40, 거래량 급증 20~30, 호가 쏠림 10~15, 세력 패턴 의심 40, AI 모델 15~25 (최대 100)
3) 등급: 40점 이상 주의, 60점 이상 경고, 80점 이상 위험. 40점 미만은 '관찰'로 세기만 하고 알리지 않는다
4) 중복 묶기: 같은 종목·같은 주 신호는 cooldown_sec(10분) 안에 같거나 낮은 등급이면 다시 알리지 않고,
   더 높은 등급이면 '격상'으로 알린다 (예: 가격 급변 뒤에 허수 호가 의심은 따로 알림)
"""

from dataclasses import dataclass, field
from datetime import datetime
from statistics import median

from anomaly.rules import Bar, RuleConfig, check_patterns

LEVELS = (("danger", "위험", 80), ("warning", "경고", 60), ("caution", "주의", 40))
LEVEL_RANK = {"observe": 0, "caution": 1, "warning": 2, "danger": 3}
PATTERN_POINTS = 40


@dataclass
class ScoreConfig:
    history: int = 120  # 종목 평소 수준 계산에 쓰는 최근 시세 수
    min_history: int = 30  # 이보다 적으면 고정 기준 사용
    price_min_pct: float = 0.5  # 이보다 작은 움직임은 평소 대비 배수가 커도 무시 (아주 잔잔한 종목 보호)
    price_z: tuple = ((6.0, 40), (4.0, 25))  # (평소 대비 배수, 점수)
    price_fixed: tuple = ((6.0, 40), (3.0, 25))  # 평소 수준을 모를 때 쓰는 고정 기준 (등락률 %, 점수)
    volume_ratio: tuple = ((6.0, 30), (3.0, 20))
    imbalance: tuple = ((0.8, 15), (0.6, 10))
    model_score: tuple = ((5.0, 25), (3.0, 15))
    caution: int = 40
    warning: int = 60
    danger: int = 80
    cooldown_sec: float = 600.0
    rules: RuleConfig = field(default_factory=RuleConfig)


@dataclass
class Signal:
    kind: str  # price_jump | volume_spike | orderbook_imbalance | 세력 패턴 type | model
    method: str  # rule | model
    points: int
    value: float
    message: str


def _tier(value: float, tiers: tuple) -> int:
    for threshold, points in tiers:
        if value >= threshold:
            return points
    return 0


def _sigma(rets: list[float]) -> float:
    """튀는 값에 덜 흔들리는 표준편차 (중앙값 절대편차 × 1.4826)"""
    m = median(rets)
    return median(abs(r - m) for r in rets) * 1.4826


def signals(bars: list[Bar], model_hit: dict | None, cfg: ScoreConfig) -> list[Signal]:
    """마지막 시세의 신호와 점수"""
    i = len(bars) - 1
    if i < 1:
        return []
    cur, prev = bars[i], bars[i - 1]
    past = bars[max(0, i - cfg.history):i]
    adaptive = len(past) >= cfg.min_history
    out: list[Signal] = []

    # 가격 급변
    if prev.price > 0:
        ret = (cur.price - prev.price) / prev.price * 100
        if adaptive:
            rets = [(b.price - a.price) / a.price * 100 for a, b in zip(past, past[1:], strict=False) if a.price > 0]
            sigma = max(_sigma(rets), 0.05) if rets else 0.05
            z = abs(ret) / sigma
            pts = _tier(z, cfg.price_z) if abs(ret) >= cfg.price_min_pct else 0
            if pts:
                msg = f"가격 {ret:+.2f}% (평소 변동의 {z:.0f}배)"
                out.append(Signal("price_jump", "rule", pts, round(ret, 2), msg))
        elif pts := _tier(abs(ret), cfg.price_fixed):
            out.append(Signal("price_jump", "rule", pts, round(ret, 2), f"가격 {ret:+.2f}% (직전 대비)"))

    # 거래량 급증
    vols = [b.volume for b in (past if adaptive else bars[max(0, i - cfg.rules.window):i])]
    if len(vols) >= 3:
        base = median(vols)
        ratio = cur.volume / base if base > 0 else 0
        pts = _tier(ratio, cfg.volume_ratio)
        if pts:
            out.append(Signal("volume_spike", "rule", pts, round(ratio, 1), f"거래량이 평소의 {ratio:.1f}배"))

    # 호가 쏠림 (혼자서는 약한 신호)
    total = cur.bid_size + cur.ask_size
    if total > 0:
        imb = (cur.bid_size - cur.ask_size) / total
        pts = _tier(abs(imb), cfg.imbalance)
        if pts:
            side = "매수" if imb > 0 else "매도"
            out.append(Signal("orderbook_imbalance", "rule", pts, round(imb, 2), f"{side} 잔량 쏠림 ({imb:+.2f})"))

    # 세력 패턴 의심 (여러 시세의 흐름)
    for a in check_patterns(bars, i, cfg.rules):
        out.append(Signal(a.type, "rule", PATTERN_POINTS, a.value, a.message))

    # AI 모델
    if model_hit:
        pts = _tier(model_hit["score"], cfg.model_score)
        if pts:
            out.append(Signal("model", "model", pts, model_hit["score"], model_hit["message"]))
    return out


def grade(score: int, cfg: ScoreConfig) -> tuple[str, str]:
    for key, label, _ in LEVELS:
        if score >= getattr(cfg, key):
            return key, label
    return "observe", "관찰"


def tick_seconds(bar: Bar, fallback: float) -> float:
    """쿨다운 계산용 시각(초). 시각을 못 읽으면 fallback"""
    for raw in (bar.market_time, bar.timestamp):
        if raw:
            try:
                return datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp()
            except ValueError:
                continue
    return fallback


@dataclass
class Cooldown:
    """같은 키(종목:주 신호)의 경보를 묶는다 (마지막으로 알린 시각·등급)"""

    seconds: float
    last: dict = field(default_factory=dict)  # 키 → (시각, 등급 순위)

    def allow(self, key: str, now: float, level: str) -> tuple[bool, bool]:
        """(알릴지, 격상인지)"""
        rank = LEVEL_RANK[level]
        prev = self.last.get(key)
        if prev and now - prev[0] < self.seconds:
            if rank <= prev[1]:
                return False, False
            self.last[key] = (now, rank)
            return True, True
        self.last[key] = (now, rank)
        return True, False
