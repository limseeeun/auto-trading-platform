"""룰 기반 이상거래 탐지

기본 규칙 (AI 모델과 비교할 기준선)
- 거래량 급증: 최근 window개 평균 대비 거래량이 volume_ratio배 이상
- 가격 급변: 직전 대비 등락률 절댓값이 price_change_pct% 이상
- 호가 불균형: (매수잔량-매도잔량)/(매수잔량+매도잔량) 절댓값이 imbalance 이상

세력 패턴 의심 규칙 (교육용 경보이며, 실제 불공정거래로 단정하지 않는다)
- 거래량 없는 급등락: 가격은 thin_move_pct% 이상 움직였는데 거래량은 평균의 thin_volume_ratio배 이하
  → 매도 호가를 비워 둔 채 적은 거래로 가격을 끌어올리는(내리는) 패턴
- 장 막판 급등락: 15:00 이후 가격이 15:00 직전 대비 close_move_pct% 이상 움직임 (종가 관여 의심)
- 통정매매 의심: 가격은 거의 그대로인데(wash_flat_pct% 이하) 평균의 wash_volume_ratio배 넘는
  비슷한 규모의 대량 거래가 wash_window개 안에 wash_min_count번 이상 반복 (서로 짜고 주고받는 거래)
- 허수 호가 의심: 한쪽에 평소의 spoof_wall_ratio배 넘는 대량 호가가 spoof_min_hold틱 이상 쌓였다가
  체결 없이 spoof_drop 이상 사라짐 (사거나 팔 생각 없이 내는 주문)
"""

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from statistics import mean, median

KST = timezone(timedelta(hours=9))


@dataclass
class Bar:
    timestamp: str
    price: float
    volume: float
    bid_size: float = 0.0  # 매수 호가 총잔량
    ask_size: float = 0.0  # 매도 호가 총잔량
    market_time: str = ""  # 장 시각 (ISO). 비어 있으면 timestamp 사용. 날짜만 있는 일봉은 시각 규칙 제외


@dataclass
class RuleConfig:
    window: int = 20
    volume_ratio: float = 3.0
    price_change_pct: float = 3.0
    imbalance: float = 0.6
    # 세력 패턴 의심
    thin_move_pct: float = 2.0
    thin_volume_ratio: float = 0.5
    close_start: str = "15:00"
    close_end: str = "15:30"
    close_move_pct: float = 2.0
    wash_window: int = 10
    wash_volume_ratio: float = 2.5
    wash_flat_pct: float = 0.3
    wash_min_count: int = 3
    wash_similarity: float = 0.2
    spoof_wall_ratio: float = 4.0
    spoof_lookback: int = 4
    spoof_min_hold: int = 2  # 벽이 최소 몇 틱 유지돼야 허수 호가로 보는지 (한 틱 튐은 호가 불균형으로만)
    spoof_drop: float = 0.6
    spoof_fill_ratio: float = 1.5


@dataclass
class Anomaly:
    timestamp: str
    # volume_spike | price_jump | orderbook_imbalance | thin_volume_move | closing_move | wash_trade | spoofing
    type: str
    value: float
    message: str = field(default="")


def check_bar(bars: list[Bar], i: int, cfg: RuleConfig) -> list[Anomaly]:
    """i번째 시세 한 건을 룰로 검사한다."""
    bar = bars[i]
    found: list[Anomaly] = []

    # 1) 거래량 급증
    past = bars[max(0, i - cfg.window):i]
    if len(past) >= 3:
        avg = mean(b.volume for b in past)
        if avg > 0 and bar.volume / avg >= cfg.volume_ratio:
            ratio = bar.volume / avg
            found.append(Anomaly(bar.timestamp, "volume_spike", round(ratio, 2), f"거래량이 평균 대비 {ratio:.1f}배"))

    # 2) 가격 급변
    if i > 0 and bars[i - 1].price > 0:
        pct = (bar.price - bars[i - 1].price) / bars[i - 1].price * 100
        if abs(pct) >= cfg.price_change_pct:
            found.append(Anomaly(bar.timestamp, "price_jump", round(pct, 2), f"직전 대비 {pct:+.2f}% 변동"))

    # 3) 호가 불균형
    total = bar.bid_size + bar.ask_size
    if total > 0:
        imb = (bar.bid_size - bar.ask_size) / total
        if abs(imb) >= cfg.imbalance:
            side = "매수" if imb > 0 else "매도"
            found.append(Anomaly(bar.timestamp, "orderbook_imbalance", round(imb, 2), f"{side} 잔량 쏠림 ({imb:+.2f})"))

    found += check_patterns(bars, i, cfg)
    return found


# ---------- 세력 패턴 의심 ----------
PATTERN_TYPES = ("thin_volume_move", "closing_move", "wash_trade", "spoofing")


def _pct(a: float, b: float) -> float:
    return (b - a) / a * 100 if a else 0.0


def kst_time(bar: Bar) -> datetime | None:
    """장 시각(KST). 시각 정보가 없는 일봉이면 None"""
    raw = bar.market_time or bar.timestamp
    if "T" not in raw and " " not in raw:
        return None
    try:
        t = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    return t.astimezone(KST) if t.tzinfo else t.replace(tzinfo=KST)


def _thin_volume_move(bars: list[Bar], i: int, cfg: RuleConfig) -> Anomaly | None:
    past = bars[max(0, i - cfg.window):i]
    if len(past) < 3 or bars[i - 1].price <= 0:
        return None
    avg = mean(b.volume for b in past)
    pct = _pct(bars[i - 1].price, bars[i].price)
    if avg > 0 and abs(pct) >= cfg.thin_move_pct and bars[i].volume <= avg * cfg.thin_volume_ratio:
        word = "급등" if pct > 0 else "급락"
        ratio = bars[i].volume / avg
        return Anomaly(bars[i].timestamp, "thin_volume_move", round(pct, 2),
                       f"거래량 없는 {word}: {pct:+.2f}% 움직였는데 거래량은 평균의 {ratio:.1f}배")
    return None


def _closing_move(bars: list[Bar], i: int, cfg: RuleConfig) -> Anomaly | None:
    now = kst_time(bars[i])
    if now is None or not (cfg.close_start <= now.strftime("%H:%M") <= cfg.close_end):
        return None
    ref = None  # 같은 날 close_start 직전 가격
    for b in reversed(bars[:i]):
        t = kst_time(b)
        if t is None or t.date() != now.date():
            break
        if t.strftime("%H:%M") < cfg.close_start:
            ref = b
            break
    if ref is None or ref.price <= 0:
        return None
    pct = _pct(ref.price, bars[i].price)
    before = _pct(ref.price, bars[i - 1].price) if bars[i - 1] is not ref else 0.0
    if abs(pct) >= cfg.close_move_pct and abs(before) < cfg.close_move_pct:  # 처음 넘는 순간만
        word = "급등" if pct > 0 else "급락"
        return Anomaly(bars[i].timestamp, "closing_move", round(pct, 2),
                       f"장 막판 {word}: {cfg.close_start} 이후 {pct:+.2f}% (종가 관여 의심)")
    return None


def _wash_trade(bars: list[Bar], i: int, cfg: RuleConfig) -> Anomaly | None:
    lo = max(0, i - cfg.wash_window + 1)
    base = bars[max(0, lo - cfg.window):lo]
    if len(base) < 3:
        return None
    avg = mean(b.volume for b in base)
    if avg <= 0:
        return None

    def flat_big(k: int) -> bool:
        b, p = bars[k], bars[k - 1]
        flat = p.price > 0 and abs(_pct(p.price, b.price)) <= cfg.wash_flat_pct
        return flat and b.volume >= avg * cfg.wash_volume_ratio

    if not flat_big(i):
        return None
    hits = [k for k in range(max(lo, 1), i + 1) if flat_big(k)]
    vols = [bars[k].volume for k in hits]
    similar = (max(vols) - min(vols)) / mean(vols) <= cfg.wash_similarity
    if len(hits) == cfg.wash_min_count and similar:  # 기준 횟수에 처음 도달한 순간만
        return Anomaly(bars[i].timestamp, "wash_trade", len(hits),
                       f"통정매매 의심: 가격 변동 없이 비슷한 규모의 대량 거래(평균의 {mean(vols) / avg:.1f}배)가 "
                       f"{len(hits)}번 반복")
    return None


def _spoofing(bars: list[Bar], i: int, cfg: RuleConfig) -> Anomaly | None:
    cur = bars[i]
    base = bars[max(0, i - cfg.spoof_lookback - cfg.window):max(0, i - cfg.spoof_lookback)]
    if len(base) < 3 or cur.bid_size + cur.ask_size <= 0:
        return None
    avg_vol = mean(b.volume for b in base)
    for side, label in (("bid_size", "매수"), ("ask_size", "매도")):
        normal = median(getattr(b, side) for b in base)
        if normal <= 0:
            continue
        def is_wall(b: Bar, side: str = side, normal: float = normal) -> bool:
            total = b.bid_size + b.ask_size
            imb = (b.bid_size - b.ask_size) / total if total else 0
            toward = imb if side == "bid_size" else -imb
            return getattr(b, side) >= normal * cfg.spoof_wall_ratio and toward >= cfg.imbalance

        for j in range(max(0, i - cfg.spoof_lookback), i):
            wall = bars[j]
            size = getattr(wall, side)
            if not is_wall(wall):
                continue
            hold = 1  # 벽이 j까지 몇 틱 연속 유지됐는지
            while j - hold >= 0 and is_wall(bars[j - hold]):
                hold += 1
            if hold < cfg.spoof_min_hold:
                continue
            gone = getattr(cur, side) <= size * (1 - cfg.spoof_drop)
            between = bars[j + 1:i + 1]
            traded = sum(b.volume for b in between)
            filled = traded > avg_vol * cfg.spoof_fill_ratio * len(between)
            moved = abs(_pct(wall.price, cur.price)) >= 1.0
            # 바로 직전 시세에서 이미 사라졌으면 그때 한 번만 알린다
            already = i - 1 > j and getattr(bars[i - 1], side) <= size * (1 - cfg.spoof_drop)
            if gone and not filled and not moved and not already:
                return Anomaly(cur.timestamp, "spoofing", round(size / normal, 1),
                               f"허수 호가 의심: 평소의 {size / normal:.1f}배 {label} 잔량이 "
                               f"{hold}틱 걸려 있다가 체결 없이 사라짐")
    return None


def check_patterns(bars: list[Bar], i: int, cfg: RuleConfig) -> list[Anomaly]:
    """세력 패턴 의심 규칙 4종"""
    if i <= 0:
        return []
    found = [f(bars, i, cfg) for f in (_thin_volume_move, _closing_move, _wash_trade, _spoofing)]
    return [a for a in found if a]


def detect(bars: list[Bar], cfg: RuleConfig | None = None) -> list[Anomaly]:
    """전체 구간 검사 (백테스트·분석용)"""
    cfg = cfg or RuleConfig()
    return [a for i in range(len(bars)) for a in check_bar(bars, i, cfg)]


def detect_last(bars: list[Bar], cfg: RuleConfig | None = None) -> list[Anomaly]:
    """가장 최근 시세만 검사 (실시간용)"""
    return check_bar(bars, len(bars) - 1, cfg or RuleConfig()) if bars else []
