"""주문 감사 로그 (추가만 하는 기록)

- 주문·체결·취소·정정, 실거래 켜기·끄기·설정 변경, 키움 키 등록·삭제, 긴급 정지를 남긴다 (실거래·가상계좌·해외 가상계좌)
- 남기는 방법은 app/audit/log.py (주문 테이블에 저장되는 순간 같은 트랜잭션에서 자동으로 남긴다)
- 앱에서는 고치거나 지울 수 없다. 보유기간(RETENTION_DAYS)이 지난 기록만 정리 작업이 지운다
- 키 원문·비밀번호는 남기지 않는다
"""

from datetime import datetime, timezone

from sqlalchemy import JSON, DateTime, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    # kiwoom(실거래) | paper(국내 가상계좌) | overseas(해외 가상계좌) | live(실거래 설정) | kill_switch | account
    category: Mapped[str] = mapped_column(String(12), index=True)
    # order.created | order.status | order.fill | paper.open | paper.closed | paper.fill | paper.cancel_all
    # overseas.fill | live.enabled | live.disabled | live.settings | key.registered | key.deleted
    # kill_switch.on | kill_switch.off | password.changed
    action: Mapped[str] = mapped_column(String(24))
    origin: Mapped[str] = mapped_column(String(10))  # strategy(자동매매) | manual(직접) | system
    target_id: Mapped[int | None] = mapped_column(Integer, nullable=True)  # 주문 ID 등
    symbol: Mapped[str | None] = mapped_column(String(20), nullable=True)
    detail: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True,
                                                 default=lambda: datetime.now(timezone.utc))
