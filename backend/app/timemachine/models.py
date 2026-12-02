"""타임머신 여행 기록 (직접 매매 세션)

세션 상태 전체(state)를 JSON으로 저장하고, 기록장 목록에 보여 줄 요약은 따로 컬럼으로 둔다.
나가기를 해도 지우지 않으므로 나중에 이어 하거나 결과를 다시 볼 수 있다.
"""

from datetime import datetime, timezone

from sqlalchemy import JSON, DateTime, Float, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


def _now() -> datetime:
    return datetime.now(timezone.utc)


class TimeTrip(Base):
    __tablename__ = "timemachine_trips"

    id: Mapped[str] = mapped_column(String(12), primary_key=True)  # 세션 ID
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    market: Mapped[str] = mapped_column(String(10))  # domestic | overseas
    status: Mapped[str] = mapped_column(String(10), default="active")  # active | finished
    start_date: Mapped[str] = mapped_column(String(10))
    trip_date: Mapped[str] = mapped_column(String(10))
    initial_cash: Mapped[float] = mapped_column(Float)
    equity: Mapped[float] = mapped_column(Float)
    return_pct: Mapped[float] = mapped_column(Float, default=0.0)
    trades: Mapped[int] = mapped_column(Integer, default=0)
    symbols: Mapped[int] = mapped_column(Integer, default=0)  # 매매한 종목 수
    state: Mapped[dict] = mapped_column(JSON)
    result: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # 끝낸 여행의 결과 (복기 포함)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now, index=True)
