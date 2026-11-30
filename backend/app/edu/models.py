"""교육 페이지 테이블: 학습 진도, 레슨 결과, 교육용 가상계좌

교육용 가상계좌는 모의투자 페이지(팀원 2)의 가상계좌와 별개다.
"""

from datetime import date, datetime, timezone

from sqlalchemy import BigInteger, Date, DateTime, Float, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


def _now() -> datetime:
    return datetime.now(timezone.utc)


class EduProgress(Base):
    __tablename__ = "edu_progress"

    user_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    xp: Mapped[int] = mapped_column(Integer, default=0)
    streak: Mapped[int] = mapped_column(Integer, default=0)
    best_streak: Mapped[int] = mapped_column(Integer, default=0)
    last_study_date: Mapped[date | None] = mapped_column(Date, nullable=True)


class EduLessonResult(Base):
    __tablename__ = "edu_lesson_results"
    __table_args__ = (UniqueConstraint("user_id", "lesson_id", name="uq_edu_lesson"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    lesson_id: Mapped[str] = mapped_column(String(20))
    stars: Mapped[int] = mapped_column(Integer)  # 1~3 (가장 좋았던 기록)
    attempts: Mapped[int] = mapped_column(Integer, default=1)
    completed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class EduAccount(Base):
    __tablename__ = "edu_accounts"

    user_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # 금액은 모두 원 단위 정수. 평균 단가(avg_price)만 나눗셈 결과라 소수로 둔다
    initial_cash: Mapped[int] = mapped_column(BigInteger)
    cash: Mapped[int] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class EduPortfolioSnapshot(Base):
    """기간별 수익률 계산을 위한 사용자별 일일 계좌 가치."""

    __tablename__ = "edu_portfolio_snapshots"
    __table_args__ = (UniqueConstraint("user_id", "snapshot_date", name="uq_edu_portfolio_snapshot"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    snapshot_date: Mapped[date] = mapped_column(Date, index=True)
    equity: Mapped[float] = mapped_column(Float)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


class EduPosition(Base):
    __tablename__ = "edu_positions"
    __table_args__ = (UniqueConstraint("user_id", "symbol", name="uq_edu_position"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    symbol: Mapped[str] = mapped_column(String(20))
    quantity: Mapped[int] = mapped_column(Integer)
    avg_price: Mapped[float] = mapped_column(Float)


class EduTrade(Base):
    __tablename__ = "edu_trades"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    symbol: Mapped[str] = mapped_column(String(20))
    side: Mapped[str] = mapped_column(String(4))
    quantity: Mapped[int] = mapped_column(Integer)
    price: Mapped[int] = mapped_column(Integer)
    fee: Mapped[int] = mapped_column(Integer)
    realized_pnl: Mapped[int | None] = mapped_column(BigInteger, nullable=True)  # 매도 시 실현손익
    # 자동매매 주문이면 전략 ID, 직접 주문이면 None
    strategy_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class EduOpenOrder(Base):
    """가상계좌 지정가 미체결 주문. 체결되면 EduTrade를 남기고 지우고, 취소해도 지운다."""

    __tablename__ = "edu_open_orders"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    symbol: Mapped[str] = mapped_column(String(20), index=True)
    side: Mapped[str] = mapped_column(String(4))
    quantity: Mapped[int] = mapped_column(Integer)
    price: Mapped[int] = mapped_column(Integer)  # 지정가
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class EduWatch(Base):
    """가상계좌 연습 관심종목"""

    __tablename__ = "edu_watchlist"
    __table_args__ = (UniqueConstraint("user_id", "symbol", name="uq_edu_watch"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    symbol: Mapped[str] = mapped_column(String(20))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
