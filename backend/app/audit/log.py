"""감사 로그 남기기

주문 테이블에 행이 생기거나 상태가 바뀌면 SQLAlchemy 이벤트가 같은 트랜잭션에서 audit_logs에 한 줄을 남긴다.
→ 실거래 주문·자동매매·정정·대사·체결 통보·긴급 정지 등 어느 경로로 바뀌어도 빠지지 않고,
  주문 저장이 롤백되면 감사 로그도 같이 롤백된다.

ORM을 거치지 않는 일괄 삭제(edu.account.cancel_all)는 add()로 직접 남긴다.
AuditLog를 ORM으로 고치거나 지우려 하면 예외를 낸다 (보유기간 정리는 purge_old의 일괄 삭제만).
"""

import asyncio
import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, event, inspect
from sqlalchemy.orm import Session

from app import db
from app.audit.models import AuditLog
from app.edu.models import EduOpenOrder, EduTrade
from app.overseas.models import OverseasTrade
from app.trading.models import KillSwitch, KiwoomOrder, KiwoomSetting

log = logging.getLogger("uvicorn.error")
RETENTION_DAYS = 365

_table = AuditLog.__table__


def _origin(strategy_id) -> str:
    return "strategy" if strategy_id is not None else "manual"


def _write(connection, **row) -> None:
    row.setdefault("detail", {})
    row["created_at"] = datetime.now(timezone.utc)
    connection.execute(_table.insert().values(**row))


def _changed(target, name: str):
    """(바뀌기 전, 바뀐 뒤) 또는 바뀌지 않았으면 None"""
    h = inspect(target).attrs[name].history
    if not h.has_changes():
        return None
    return (h.deleted[0] if h.deleted else None), (h.added[0] if h.added else None)


def add(s: Session, user_id: int, category: str, action: str, origin: str = "system", **kw) -> None:
    """ORM 이벤트로 잡히지 않는 일에 직접 남긴다 (호출한 쪽이 commit)"""
    s.add(AuditLog(user_id=user_id, category=category, action=action, origin=origin, **kw))


# ---------- 실거래 주문 ----------
@event.listens_for(KiwoomOrder, "after_insert")
def _kiwoom_order_created(mapper, connection, o: KiwoomOrder) -> None:
    _write(connection, user_id=o.user_id, category="kiwoom", action="order.created", origin=_origin(o.strategy_id),
           target_id=o.id, symbol=o.symbol, detail={
               "env": o.env, "side": o.side, "quantity": o.quantity, "order_type": o.order_type, "price": o.price,
               "status": o.status, "message": o.message, "strategy_id": o.strategy_id,
               "modified_from": o.modified_from, "blocked": (o.reason or {}).get("blocked"),
           })


@event.listens_for(KiwoomOrder, "after_update")
def _kiwoom_order_updated(mapper, connection, o: KiwoomOrder) -> None:
    status, filled = _changed(o, "status"), _changed(o, "filled_qty")
    if status is None and filled is None:
        return
    _write(connection, user_id=o.user_id, category="kiwoom", action="order.status" if status else "order.fill",
           origin=_origin(o.strategy_id), target_id=o.id, symbol=o.symbol, detail={
               "env": o.env, "status": {"from": status[0], "to": status[1]} if status else o.status,
               "filled_qty": o.filled_qty, "filled_price": o.filled_price, "message": o.message,
           })


# ---------- 국내 가상계좌 ----------
@event.listens_for(EduOpenOrder, "after_insert")
def _paper_open(mapper, connection, o: EduOpenOrder) -> None:
    _write(connection, user_id=o.user_id, category="paper", action="paper.open", origin="manual", target_id=o.id,
           symbol=o.symbol, detail={"side": o.side, "quantity": o.quantity, "price": o.price})


@event.listens_for(EduOpenOrder, "after_delete")
def _paper_closed(mapper, connection, o: EduOpenOrder) -> None:
    # 체결·취소·정정 모두 미체결 행을 지운다. 체결이면 같은 시각에 paper.fill이 함께 남는다
    _write(connection, user_id=o.user_id, category="paper", action="paper.closed", origin="manual", target_id=o.id,
           symbol=o.symbol, detail={"side": o.side, "quantity": o.quantity, "price": o.price})


@event.listens_for(EduTrade, "after_insert")
def _paper_fill(mapper, connection, t: EduTrade) -> None:
    _write(connection, user_id=t.user_id, category="paper", action="paper.fill", origin=_origin(t.strategy_id),
           target_id=t.id, symbol=t.symbol, detail={
               "side": t.side, "quantity": t.quantity, "price": t.price, "fee": t.fee,
               "realized_pnl": t.realized_pnl, "strategy_id": t.strategy_id,
           })


# ---------- 해외 가상계좌 ----------
@event.listens_for(OverseasTrade, "after_insert")
def _overseas_fill(mapper, connection, t: OverseasTrade) -> None:
    _write(connection, user_id=t.user_id, category="overseas", action="overseas.fill", origin="manual",
           target_id=t.id, symbol=t.symbol, detail={
               "side": t.side, "quantity": t.quantity, "price_cents": t.price_cents, "fee_cents": t.fee_cents,
               "fx_rate": t.fx_rate,
           })


# ---------- 실거래 설정·긴급 정지 ----------
def _setting_event(connection, st: KiwoomSetting, inserted: bool) -> None:
    enabled = (None, st.enabled) if inserted else _changed(st, "enabled")
    if enabled and bool(enabled[0]) != bool(enabled[1]):
        _write(connection, user_id=st.user_id, category="live",
               action="live.enabled" if st.enabled else "live.disabled", origin="system",
               detail={"env": st.env, "reason": st.disabled_reason})
    limits = ("env", "max_order_amount", "daily_loss_limit", "max_position_pct", "max_daily_orders")
    changes = {} if inserted else {k: v for k in limits if (v := _changed(st, k))}
    if changes:
        _write(connection, user_id=st.user_id, category="live", action="live.settings", origin="manual",
               detail={k: {"from": a, "to": b} for k, (a, b) in changes.items()})


@event.listens_for(KiwoomSetting, "after_insert")
def _setting_inserted(mapper, connection, st: KiwoomSetting) -> None:
    _setting_event(connection, st, inserted=True)


@event.listens_for(KiwoomSetting, "after_update")
def _setting_updated(mapper, connection, st: KiwoomSetting) -> None:
    _setting_event(connection, st, inserted=False)


def _kill_switch_event(connection, ks: KillSwitch, before) -> None:
    if bool(before) != bool(ks.active):
        _write(connection, user_id=ks.user_id, category="kill_switch",
               action="kill_switch.on" if ks.active else "kill_switch.off", origin="manual")


@event.listens_for(KillSwitch, "after_insert")
def _kill_inserted(mapper, connection, ks: KillSwitch) -> None:
    _kill_switch_event(connection, ks, False)


@event.listens_for(KillSwitch, "after_update")
def _kill_updated(mapper, connection, ks: KillSwitch) -> None:
    active = _changed(ks, "active")
    if active:
        _kill_switch_event(connection, ks, active[0])


# ---------- 고치거나 지우지 못하게 ----------
@event.listens_for(AuditLog, "before_update")
@event.listens_for(AuditLog, "before_delete")
def _immutable(mapper, connection, target) -> None:
    raise RuntimeError("감사 로그는 고치거나 지울 수 없습니다")


# ---------- 보유기간 정리 ----------
def purge_old(s: Session, now: datetime | None = None) -> int:
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(days=RETENTION_DAYS)
    n = s.execute(delete(AuditLog).where(AuditLog.created_at < cutoff)).rowcount
    s.commit()
    return n or 0


async def purge_forever(every: float = 6 * 3600) -> None:
    """보유기간(1년)이 지난 감사 로그를 6시간마다 지운다"""
    while True:
        try:
            def _run() -> int:
                with db.new_session() as s:
                    return purge_old(s)
            n = await asyncio.to_thread(_run)
            if n:
                log.info("감사 로그 %d건 삭제 (%d일 경과)", n, RETENTION_DAYS)
        except Exception as e:  # noqa: BLE001 - 정리 실패로 서버가 멈추면 안 된다
            log.warning("감사 로그 정리 실패: %s", type(e).__name__)
        await asyncio.sleep(every)


def recent(s: Session, user_id: int, limit: int = 100, category: str | None = None) -> list[dict]:
    from sqlalchemy import select

    q = select(AuditLog).where(AuditLog.user_id == user_id)
    if category:
        q = q.where(AuditLog.category == category)
    rows = s.scalars(q.order_by(AuditLog.id.desc()).limit(limit))
    return [{
        "id": a.id, "category": a.category, "action": a.action, "origin": a.origin, "target_id": a.target_id,
        "symbol": a.symbol, "detail": a.detail, "created_at": a.created_at.isoformat(),
    } for a in rows]
