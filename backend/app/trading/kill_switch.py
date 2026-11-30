"""긴급 정지 (킬 스위치): 내 자동매매를 한 번에 멈춘다

켜면
  1. 내 전략 전부 끄기 (모의·실거래)
  2. 실거래 비활성화
  3. (선택) 미체결 주문 전부 취소: 가상계좌 + 키움. 키움 취소 실패는 failed_cancels로 알려 준다
켜져 있는 동안
  - 전략 켜기, 실거래 활성화 → 409 KILL_SWITCH_ACTIVE
  - 자동매매 주문 → BLOCKED (block_code kill_switch)
  - 가상계좌 직접 주문은 허용. 실거래는 꺼져 있으므로 직접 주문도 막힌다 (취소는 가능)
해제해도 전략은 꺼진 채로 남는다 (하나씩 다시 켜야 함)
"""

from datetime import datetime, timezone

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app import db
from app.core.errors import ApiError
from app.edu import account as edu_account
from app.strategy.models import Strategy
from app.trading.models import KillSwitch, KiwoomOrder, KiwoomSetting

OPEN_STATUSES = ("SUBMITTED", "PARTIAL")


def state(s: Session, user_id: int) -> dict:
    ks = s.get(KillSwitch, user_id)
    active = bool(ks and ks.active)
    return {"active": active, "activated_at": ks.activated_at.isoformat() if active and ks.activated_at else None}


def is_active(user_id: int) -> bool:
    with db.new_session() as s:
        ks = s.get(KillSwitch, user_id)
        return bool(ks and ks.active)


def ensure_inactive(s: Session, user_id: int) -> None:
    """긴급 정지 중이면 409 (전략 켜기·실거래 활성화 전에 호출)"""
    if state(s, user_id)["active"]:
        raise ApiError(409, "KILL_SWITCH_ACTIVE", "긴급 정지 중이에요. 먼저 긴급 정지를 해제해 주세요")


def activate(s: Session, user_id: int, cancel_open_orders: bool) -> dict:
    """DB 쪽 작업 (전략 끄기, 실거래 끄기, 가상계좌 미체결 취소). 키움 미체결 목록은 API에서 취소한다"""
    ks = s.get(KillSwitch, user_id) or KillSwitch(user_id=user_id)
    ks.active = True
    ks.activated_at = datetime.now(timezone.utc)
    s.add(ks)
    disabled = s.execute(
        update(Strategy).where(Strategy.user_id == user_id, Strategy.enabled.is_(True)).values(enabled=False)
    ).rowcount
    setting = s.get(KiwoomSetting, user_id)
    kiwoom_disabled = bool(setting and setting.enabled)
    if kiwoom_disabled:
        setting.enabled = False
        setting.disabled_reason = "긴급 정지로 꺼졌습니다"
    s.commit()
    edu_cancelled = edu_account.cancel_all(s, user_id) if cancel_open_orders else 0
    return {
        **state(s, user_id),
        "strategies_disabled": disabled or 0,
        "kiwoom_disabled": kiwoom_disabled,
        "cancelled": {"edu": edu_cancelled, "kiwoom": 0},
        "failed_cancels": [],
    }


def kiwoom_open_orders(s: Session, user_id: int) -> list[KiwoomOrder]:
    q = select(KiwoomOrder).where(
        KiwoomOrder.user_id == user_id, KiwoomOrder.status.in_(OPEN_STATUSES), KiwoomOrder.ord_no.is_not(None)
    )
    return list(s.scalars(q.order_by(KiwoomOrder.id)))


def deactivate(s: Session, user_id: int) -> dict:
    ks = s.get(KillSwitch, user_id)
    if ks and ks.active:
        ks.active = False
        s.commit()
    return state(s, user_id)
