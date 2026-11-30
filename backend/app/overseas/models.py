from datetime import datetime, timezone

from sqlalchemy import BigInteger, DateTime, Float, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


def _now() -> datetime:
    return datetime.now(timezone.utc)


class OverseasAccount(Base):
    __tablename__ = "overseas_accounts"

    user_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    initial_cash_cents: Mapped[int] = mapped_column(BigInteger)
    cash_cents: Mapped[int] = mapped_column(BigInteger)
    # 계좌를 시작(초기화)한 때의 달러/원 환율. 원화 기준 손익의 기준점
    initial_fx_rate: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class OverseasPosition(Base):
    __tablename__ = "overseas_positions"
    __table_args__ = (UniqueConstraint("user_id", "symbol", name="uq_overseas_position"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    symbol: Mapped[str] = mapped_column(String(12), index=True)
    quantity: Mapped[int] = mapped_column(Integer)
    avg_price_cents: Mapped[int] = mapped_column(BigInteger)
    # 매수 금액으로 가중 평균한 매수 당시 환율 (평단 × 수량 × 이 값 = 원화 매입금액)
    avg_fx_rate: Mapped[float | None] = mapped_column(Float, nullable=True)


class OverseasTrade(Base):
    __tablename__ = "overseas_trades"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    symbol: Mapped[str] = mapped_column(String(12), index=True)
    side: Mapped[str] = mapped_column(String(4))
    quantity: Mapped[int] = mapped_column(Integer)
    price_cents: Mapped[int] = mapped_column(BigInteger)
    fee_cents: Mapped[int] = mapped_column(BigInteger)
    realized_pnl_cents: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    fx_rate: Mapped[float | None] = mapped_column(Float, nullable=True)  # 체결 당시 달러/원 환율
    realized_pnl_krw: Mapped[int | None] = mapped_column(BigInteger, nullable=True)  # 원화 기준 실현손익(원)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
