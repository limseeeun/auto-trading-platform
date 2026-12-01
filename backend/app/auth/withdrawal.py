"""회원 탈퇴: 사용자 데이터 삭제

개인정보 처리방침 "탈퇴하면 바로 지워요"에 맞춰 지운다.
- DB: user_id 칼럼이 있는 모든 테이블에서 이 사용자 행을 지운다 (새 테이블이 생겨도 자동으로 포함)
  예외 ─ KEEP_TABLES: login_attempts (계정 보호용, 처리방침대로 3개월 뒤 자동 삭제)
       ─ ANONYMIZE_TABLES: audit_logs (주문 감사 기록은 1년 보관. user_id를 0으로 바꿔 누구 것인지 알 수 없게 함)
- Vault: 등록한 키움 키 (mock·real)
- Redis: 타임머신 세션, 중복 주문 방지 키, 실거래 일일 기준값·대사 보고서, 알림 목록의 내 주문 알림
- 위험 고지 동의 기록은 아직 서버에 저장하지 않으므로 지울 것이 없다 (저장하게 되면 1년 분리보관 규칙 추가)

실거래가 켜져 있거나 키움에 미체결 주문이 남아 있으면 탈퇴를 막는다 (내 계좌에 주문이 남은 채 연결이 끊기지 않게).
"""

import json
import logging

from redis.exceptions import RedisError
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app import db
from app.audit.models import AuditLog
from app.auth.models import User
from app.trading import user_keys
from app.trading.broker import OPEN_STATUSES, UNKNOWN
from app.trading.models import KiwoomOrder, KiwoomSetting

log = logging.getLogger("uvicorn.error")

KEEP_TABLES = {"login_attempts"}
ANONYMIZE_TABLES = {AuditLog.__tablename__}
ANONYMOUS_USER_ID = 0


class LiveTradingActive(Exception):
    pass


def ensure_no_live_trading(s: Session, user_id: int) -> None:
    st = s.get(KiwoomSetting, user_id)
    if st and st.enabled:
        raise LiveTradingActive("실거래가 켜져 있어요. 실거래를 끈 뒤 탈퇴해 주세요")
    open_order = s.scalar(select(KiwoomOrder.id).where(
        KiwoomOrder.user_id == user_id, KiwoomOrder.status.in_((*OPEN_STATUSES, UNKNOWN))).limit(1))
    if open_order is not None:
        raise LiveTradingActive("키움에 미체결 주문이 남아 있어요. 주문을 취소하거나 체결된 뒤 탈퇴해 주세요")


def user_tables() -> list:
    return [t for t in db.Base.metadata.sorted_tables if "user_id" in t.columns]


def delete_db_rows(s: Session, user_id: int) -> dict[str, int]:
    """한 트랜잭션으로 지운다. 테이블별로 지운(또는 익명화한) 행 수"""
    counts: dict[str, int] = {}
    for table in reversed(user_tables()):  # 참조하는 쪽(orders → strategies)부터
        if table.name in KEEP_TABLES:
            continue
        if table.name in ANONYMIZE_TABLES:
            stmt = update(table).where(table.c.user_id == user_id).values(user_id=ANONYMOUS_USER_ID)
        else:
            stmt = delete(table).where(table.c.user_id == user_id)
        n = s.execute(stmt.execution_options(synchronize_session=False)).rowcount or 0
        if n:
            counts[table.name] = n
    s.execute(delete(User).where(User.id == user_id).execution_options(synchronize_session=False))
    s.commit()
    return counts


def delete_vault_keys(user_id: int) -> None:
    """등록한 키움 키를 지운다. Vault에 연결할 수 없으면 user_keys.VaultUnavailable (DB는 지우지 않은 상태)"""
    for env in ("mock", "real"):
        user_keys.delete(user_id, env)


async def delete_redis(r, user_id: int) -> int:
    """Redis의 사용자 데이터. 대부분 24시간 안에 저절로 사라지지만 바로 지운다 (실패해도 탈퇴는 진행)"""
    n = 0
    try:
        for pattern in (f"idem:{user_id}:*", f"kiwoom:daystart:{user_id}:*"):
            async for key in r.scan_iter(match=pattern):
                n += await r.delete(key)
        n += await r.delete(f"kiwoom:reconcile:{user_id}")
        async for key in r.scan_iter(match="tm:*"):
            raw = await r.get(key)
            try:
                if raw and json.loads(raw).get("user_id") == user_id:
                    n += await r.delete(key)
            except (ValueError, AttributeError):
                continue
        for raw in await r.lrange("alerts", 0, -1):
            try:
                mine = json.loads(raw).get("user_id") == user_id
            except (ValueError, AttributeError):
                mine = False
            if mine:
                n += await r.lrem("alerts", 0, raw)
    except RedisError as e:
        log.warning("탈퇴 Redis 정리 실패 (24시간 안에 만료됨): %s", type(e).__name__)
    return n
