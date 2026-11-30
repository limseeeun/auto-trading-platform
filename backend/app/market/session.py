"""한국거래소 정규장 운영 상태 (KST)

    ~08:30  pre_open          주문 거부
    08:30~  opening_auction   장 시작 동시호가 (09:00에 한꺼번에 체결)
    09:00~  open              정규장
    15:20~  closing_auction   장 마감 동시호가 (15:30에 한꺼번에 체결)
    15:30~  closed            주문 거부
    주말·공휴일·휴장일은 holiday

실거래(키움)에만 적용한다. 가상계좌는 과거 분봉을 반복 재생하므로 24시간 주문할 수 있다.
시간외 거래(장전·장후 시간외)는 다루지 않는다. 장 마감 후 주문은 예약하지 않고 거부한다.
"""

from datetime import date, datetime, time, timedelta

from app.core.config import settings
from app.kiwoom.client import KST

AUCTION_OPEN = time(8, 30)
MARKET_OPEN = time(9, 0)
AUCTION_CLOSE = time(15, 20)
MARKET_CLOSE = time(15, 30)

# 한국거래소 휴장일 (주말 제외). 매년 12월 거래소 공지(KRX 휴장일 안내)로 다음 해 것을 확인해서 넣는다.
# 임시 공휴일처럼 갑자기 생기는 휴장일은 환경변수 MARKET_EXTRA_HOLIDAYS="2026-06-03,..." 로 더한다.
KRX_HOLIDAYS = {
    # 2026
    "2026-01-01", "2026-02-16", "2026-02-17", "2026-02-18", "2026-03-02", "2026-05-01", "2026-05-05",
    "2026-05-25", "2026-06-03", "2026-08-17", "2026-09-24", "2026-09-25", "2026-10-05", "2026-10-09",
    "2026-12-25", "2026-12-31",
    # 2027
    "2027-01-01", "2027-02-08", "2027-02-09", "2027-03-01", "2027-05-05", "2027-05-13", "2027-08-16",
    "2027-09-14", "2027-09-15", "2027-09-16", "2027-10-04", "2027-10-11", "2027-12-27", "2027-12-31",
}  # fmt: skip

STATUS_TEXT = {
    "pre_open": ("장 시작 전", "08:30부터 주문할 수 있어요"),
    "opening_auction": ("장 시작 동시호가", "09:00에 모아 둔 주문을 한꺼번에 체결해요"),
    "open": ("정규장", "지금 주문하면 바로 체결될 수 있어요"),
    "closing_auction": ("장 마감 동시호가", "15:30에 모아 둔 주문을 한꺼번에 체결해요"),
    "closed": ("장 마감", "오늘 장은 끝났어요"),
    "holiday": ("휴장일", "오늘은 장이 열리지 않아요"),
}
ACCEPTING = ("opening_auction", "open", "closing_auction")


def _holidays() -> set[str]:
    extra = {d.strip() for d in (settings.market_extra_holidays or "").split(",") if d.strip()}
    return KRX_HOLIDAYS | extra


def now_kst() -> datetime:
    """현재 시각. 테스트에서 바꿔 끼운다"""
    return datetime.now(KST)


def is_trading_day(day: date) -> bool:
    return day.weekday() < 5 and day.isoformat() not in _holidays()


def next_trading_day(day: date) -> date:
    day += timedelta(days=1)
    while not is_trading_day(day):
        day += timedelta(days=1)
    return day


def _at(day: date, t: time) -> datetime:
    return datetime.combine(day, t, tzinfo=KST)


def status(now: datetime | None = None) -> dict:
    now = (now or now_kst()).astimezone(KST)
    today = now.date()
    trading = is_trading_day(today)
    t = now.time()
    if not trading:
        code = "holiday"
    elif t < AUCTION_OPEN:
        code = "pre_open"
    elif t < MARKET_OPEN:
        code = "opening_auction"
    elif t < AUCTION_CLOSE:
        code = "open"
    elif t < MARKET_CLOSE:
        code = "closing_auction"
    else:
        code = "closed"
    # 다음 개장: 오늘 09:00 전이면 오늘, 아니면 다음 거래일
    next_day = today if trading and t < MARKET_OPEN else next_trading_day(today)
    label, message = STATUS_TEXT[code]
    return {
        "now": now.isoformat(timespec="seconds"),
        "status": code,
        "is_trading_day": trading,
        "accepting_orders": code in ACCEPTING,
        "label": label,
        "message": message,
        "opens_at": _at(today, MARKET_OPEN).isoformat() if trading else None,
        "closes_at": _at(today, MARKET_CLOSE).isoformat() if trading else None,
        "next_open_at": _at(next_day, MARKET_OPEN).isoformat(),
        "practice_always_open": True,
    }


def closed_message(st: dict) -> str:
    nxt = datetime.fromisoformat(st["next_open_at"])
    weekday = "월화수목금토일"[nxt.weekday()]
    return f"{st['label']}이라 주문할 수 없어요. 다음 개장: {nxt.month}월 {nxt.day}일({weekday}) 09:00"
