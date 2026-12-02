"""PostgreSQL 연결 (SQLAlchemy). 테스트에서는 SQLite 메모리 DB로 교체한다."""

import logging
import time

from sqlalchemy import Integer, create_engine, inspect, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import StaticPool

log = logging.getLogger("uvicorn.error")


class Base(DeclarativeBase):
    pass


engine = None
SessionLocal: sessionmaker | None = None


def configure(url: str) -> None:
    global engine, SessionLocal
    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+psycopg://", 1)
    kwargs = {}
    if url.startswith("sqlite"):
        kwargs = {"connect_args": {"check_same_thread": False}, "poolclass": StaticPool}
    engine = create_engine(url, pool_pre_ping=True, **kwargs)
    SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)


def init_db(retries: int = 30, delay: float = 2.0) -> None:
    """테이블 생성. PostgreSQL 컨테이너가 늦게 뜰 수 있어서 재시도한다."""
    from app.audit import log as _au  # noqa: F401 - 감사 로그 테이블과 주문 이벤트 등록
    from app.auth import models as _a  # noqa: F401 - 테이블 등록
    from app.edu import models as _e  # noqa: F401
    from app.history import models as _h  # noqa: F401
    from app.overseas import models as _o  # noqa: F401
    from app.price_alerts import models as _p  # noqa: F401
    from app.strategy import models  # noqa: F401
    from app.timemachine import models as _tm  # noqa: F401 - 타임머신 여행 기록
    from app.trading import models as _t  # noqa: F401

    for i in range(retries):
        try:
            Base.metadata.create_all(engine)
            _migrate()
            return
        except OperationalError:
            log.info("DB 연결 대기 중... (%d/%d)", i + 1, retries)
            time.sleep(delay)
    raise RuntimeError("DB에 연결할 수 없습니다")


# create_all은 이미 있는 테이블에 컬럼을 추가하지 않으므로, 기존 볼륨(pg-data)을 쓰는 환경을 위해 직접 추가한다
_ADDED_COLUMNS = {
    "users": {
        "password_changed_at": "TIMESTAMP WITH TIME ZONE",
        "password_reminder_snoozed_at": "TIMESTAMP WITH TIME ZONE",
    },
    "strategies": {
        "user_id": "INTEGER",
        "account": "VARCHAR(10)",
        "take_profit_pct": "FLOAT",
        "stop_loss_pct": "FLOAT",
    },
    "orders": {"user_id": "INTEGER"},
    "edu_trades": {"strategy_id": "INTEGER"},
    "kiwoom_settings": {"max_position_pct": "INTEGER DEFAULT 30", "max_daily_orders": "INTEGER DEFAULT 20"},
    "kiwoom_orders": {"modified_from": "INTEGER"},
    "overseas_accounts": {"initial_fx_rate": "FLOAT"},
    "overseas_positions": {"avg_fx_rate": "FLOAT"},
    "overseas_trades": {"fx_rate": "FLOAT", "realized_pnl_krw": "BIGINT"},
}


# 이미 만들어진 컬럼의 타입을 바꿀 것. 기존 값은 반올림해서 옮긴다 (PostgreSQL만, SQLite는 테스트용 새 DB라 필요 없음)
_ALTERED_TYPES = {
    # 가상계좌 금액: 실수 → 원 단위 정수 (avg_price는 소수가 생기는 값이라 그대로)
    "edu_accounts": {"initial_cash": "BIGINT", "cash": "BIGINT"},
    "edu_trades": {"price": "INTEGER", "fee": "INTEGER", "realized_pnl": "BIGINT"},
    "edu_open_orders": {"price": "INTEGER"},
}


def _migrate() -> None:
    insp = inspect(engine)
    with engine.begin() as conn:
        for table, cols in _ADDED_COLUMNS.items():
            existing = {c["name"] for c in insp.get_columns(table)}
            for col, typ in cols.items():
                if col not in existing:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {typ}"))
                    log.info("DB 컬럼 추가: %s.%s", table, col)
        if engine.dialect.name != "postgresql":
            return
        for table, cols in _ALTERED_TYPES.items():
            current = {c["name"]: c["type"] for c in insp.get_columns(table)}
            for col, typ in cols.items():
                if col in current and not isinstance(current[col], Integer):
                    conn.execute(text(f"ALTER TABLE {table} ALTER COLUMN {col} TYPE {typ} USING ROUND({col})::{typ}"))
                    log.info("DB 컬럼 타입 변경: %s.%s → %s", table, col, typ)


def get_session():
    with SessionLocal() as session:
        yield session


def new_session() -> Session:
    return SessionLocal()
