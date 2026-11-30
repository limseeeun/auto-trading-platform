"""KiwoomBroker: 사용자 키로 키움에 주문

place_order 순서
  장 운영 시간 → 긴급 정지(자동매매만) → 설정 확인 → 1회 주문 한도 → 오늘 주문 수 → 사용자 키 조회
  → 잔고 조회 → 일일 손실 한도 → 종목 비중(매수만) → 키움 주문 → 기록
  어느 단계에서 막혀도 주문 기록(BLOCKED/REJECTED)과 사유를 남긴다.
  키움 return_code 0은 '접수'이므로 상태는 SUBMITTED. 체결은 sync_orders로 갱신한다.
  주문을 보낸 뒤 응답을 못 받으면(시간 초과·연결 끊김) 들어갔는지 알 수 없으므로 다시 보내지 않고
  UNKNOWN으로 남긴다. reconcile.py가 키움 주문 내역과 맞춰 SUBMITTED/FILLED/REJECTED로 바꾼다.
  위험 제한 확인에 필요한 Redis가 안 되면 주문을 보내지 않는다 (BLOCKED risk_unavailable).
"""

import asyncio
import logging
from datetime import datetime, time, timezone

from redis.exceptions import RedisError
from sqlalchemy import func, select

from app import db
from app.core.config import settings
from app.kiwoom import parse, platform
from app.kiwoom.client import KST, KiwoomCredentials, KiwoomError, KiwoomTradeApi, KiwoomTransportError
from app.market import session as market_session
from app.trading import credentials, kill_switch, risk
from app.trading.models import KiwoomOrder, KiwoomSetting

log = logging.getLogger("uvicorn.error")

OPEN_STATUSES = ("SUBMITTED", "PARTIAL")
UNKNOWN = "UNKNOWN"  # 키움에 보냈지만 응답을 못 받아 접수 여부를 모름
NOT_COUNTED = ("BLOCKED", "REJECTED")  # 오늘 주문 수에 세지 않는 상태
_apis: dict[str, KiwoomTradeApi] = {}
transport = None  # 테스트에서 가짜 키움 서버(httpx.MockTransport)로 바꾼다


def trade_api(creds: KiwoomCredentials, r=None) -> KiwoomTradeApi:
    """키마다 클라이언트 하나를 재사용 (토큰·호출 간격 공유). 팀 키면 서버의 팀 KiwoomClient를 같이 쓴다"""
    api = _apis.get(creds.key_id)
    if api is None or api.creds != creds:
        shared = platform.team_client() if creds == platform.team_credentials() else None
        per_sec = settings.kiwoom_rest_per_sec
        api = KiwoomTradeApi(creds, client=shared, transport=transport, min_interval=1 / per_sec if per_sec > 0 else 0)
        _apis[creds.key_id] = api
    return api


def reset_apis() -> None:
    _apis.clear()


def to_dict(o: KiwoomOrder) -> dict:
    return {
        "id": o.id, "user_id": o.user_id, "strategy_id": o.strategy_id, "strategy_name": o.strategy_name,
        "env": o.env, "symbol": o.symbol, "side": o.side, "quantity": o.quantity, "order_type": o.order_type,
        "price": o.price, "ord_no": o.ord_no, "status": o.status, "filled_qty": o.filled_qty,
        "filled_price": o.filled_price, "message": o.message, "reason": o.reason,
        "block_code": (o.reason or {}).get("blocked") if o.status == "BLOCKED" else None,
        "modified_from": o.modified_from,
        "created_at": o.created_at.isoformat() if o.created_at else None,
    }


# ---------- DB (동기, to_thread로 호출) ----------
def load_setting(user_id: int) -> KiwoomSetting | None:
    with db.new_session() as s:
        return s.get(KiwoomSetting, user_id)


def today_order_count(user_id: int) -> int:
    """오늘(KST) 키움에 보낸 주문 수. 막히거나 거부된 주문, 정정으로 생긴 주문은 세지 않는다"""
    start = datetime.combine(datetime.now(KST).date(), time.min, tzinfo=KST).astimezone(timezone.utc)
    with db.new_session() as s:
        return s.scalar(select(func.count(KiwoomOrder.id)).where(
            KiwoomOrder.user_id == user_id, KiwoomOrder.created_at >= start,
            KiwoomOrder.status.not_in(NOT_COUNTED), KiwoomOrder.modified_from.is_(None),
        )) or 0


def disable(user_id: int, reason: str) -> None:
    with db.new_session() as s:
        st = s.get(KiwoomSetting, user_id)
        if st and st.enabled:
            st.enabled = False
            st.disabled_reason = reason[:200]
            s.commit()


def _save(order: KiwoomOrder) -> dict:
    with db.new_session() as s:
        s.add(order)
        s.commit()
        s.refresh(order)
        return to_dict(order)


async def place_order(
    r, user_id: int, symbol: str, side: str, quantity: int, ref_price: float,
    limit_price: int | None = None, strategy_id: int | None = None, strategy_name: str | None = None,
    reason: dict | None = None,
) -> dict:
    setting = await asyncio.to_thread(load_setting, user_id)
    env = setting.env if setting else "mock"
    order = KiwoomOrder(
        user_id=user_id, strategy_id=strategy_id, strategy_name=strategy_name, env=env, symbol=symbol, side=side,
        quantity=quantity, order_type="market" if limit_price is None else "limit",
        price=float(limit_price if limit_price is not None else ref_price), reason=dict(reason or {}),
    )
    try:
        st = market_session.status()
        if not st["accepting_orders"]:  # 자동매매 주문도 장이 닫혀 있으면 보내지 않는다 (예약하지 않음)
            raise risk.RiskBlocked("market_closed", market_session.closed_message(st))
        if strategy_id is not None and await asyncio.to_thread(kill_switch.is_active, user_id):
            raise risk.RiskBlocked("kill_switch", "긴급 정지 중이라 자동매매 주문을 보내지 않았습니다")
        risk.check_order(setting, quantity * order.price)
        risk.check_daily_orders(setting, await asyncio.to_thread(today_order_count, user_id))
        creds = await asyncio.to_thread(credentials.get_credentials, user_id, env)
        if creds is None:
            raise risk.RiskBlocked("no_credentials", "등록된 키움 키가 없습니다")
        api = trade_api(creds, r)
        bal = await api.balance()
        try:
            order.reason["daily"] = await risk.check_daily_loss(r, api, setting, user_id, bal)
        except RedisError as e:
            raise risk.RiskBlocked("risk_unavailable", "일일 손실 한도를 확인할 수 없어 주문하지 않았습니다") from e
        if side == "buy":
            risk.check_position(setting, bal, symbol, quantity * order.price)
        try:
            res = await api.order(side, symbol, quantity, limit_price)
        except KiwoomTransportError as e:
            if not e.maybe_sent:
                raise  # 연결도 못 했으면 주문이 나가지 않았다 → 아래에서 REJECTED
            # 보낸 뒤 응답을 못 받음 → 들어갔을 수도 있으니 다시 보내지 않고 대사로 확인
            order.status = UNKNOWN
            order.message = "증권사 응답을 받지 못해 접수 여부를 확인하고 있어요. 같은 주문을 다시 넣지 마세요"
            order.reason["unknown_error"] = e.message
        else:
            order.ord_no = str(res.get("ord_no") or "") or None
            order.status = "SUBMITTED"
            order.message = str(res.get("return_msg") or "주문 접수")[:300]
    except risk.RiskBlocked as e:
        order.status, order.message = "BLOCKED", e.message[:300]
        order.reason["blocked"] = e.code
        if e.disable:
            await asyncio.to_thread(disable, user_id, e.message)
    except KiwoomError as e:
        order.status, order.message = "REJECTED", f"[{e.code}] {e.message}"[:300]
    except ValueError as e:
        order.status, order.message = "REJECTED", str(e)[:300]
    saved = await asyncio.to_thread(_save, order)
    log.info("키움 주문 %s: 사용자 %s %s %s %d주 (%s)",
             saved["status"], user_id, symbol, side, quantity, saved["message"])
    return saved


def _mark_modified(old_id: int, new: KiwoomOrder) -> dict:
    """원래 주문을 MODIFIED로 바꾸고 새 주문을 저장 (한 트랜잭션)"""
    with db.new_session() as s:
        old = s.get(KiwoomOrder, old_id)
        s.add(new)
        s.flush()  # new.id를 얻으려고
        old.status = "MODIFIED"
        old.message = f"→ #{new.id}로 정정"
        s.commit()
        s.refresh(new)
        return to_dict(new)


async def modify_order(r, order: KiwoomOrder, price: int, quantity: int) -> dict:
    """미체결 지정가 주문 정정. 키움은 정정하면 새 주문번호를 만들므로 새 주문 행을 만들고 원래 주문은 MODIFIED

    검사(장 운영 시간, 가격 제한, 수량)는 API에서 한다. 위험 제한은 1회 주문 한도만 다시 본다.
    키움이 거부하면 KiwoomError를 그대로 올린다 (원래 주문은 바뀌지 않음).
    """
    setting = await asyncio.to_thread(load_setting, order.user_id)
    risk.check_order(setting, quantity * price)
    creds = await asyncio.to_thread(credentials.get_credentials, order.user_id, order.env)
    if creds is None:
        raise risk.RiskBlocked("no_credentials", "등록된 키움 키가 없습니다")
    res = await trade_api(creds, r).modify(order.ord_no, order.symbol, quantity, price)
    new = KiwoomOrder(
        user_id=order.user_id, strategy_id=order.strategy_id, strategy_name=order.strategy_name, env=order.env,
        symbol=order.symbol, side=order.side, quantity=quantity, order_type="limit", price=float(price),
        ord_no=str(res.get("ord_no") or "") or None, status="SUBMITTED",
        message=str(res.get("return_msg") or "정정 접수")[:300], reason={**(order.reason or {}), "modified": True},
        modified_from=order.id,
    )
    saved = await asyncio.to_thread(_mark_modified, order.id, new)
    log.info("키움 정정 #%s → #%s: %s %d주 @ %s", order.id, saved["id"], order.symbol, quantity, price)
    return saved


# ---------- 체결 동기화 ----------
def _norm_no(no) -> str:
    return str(no or "").strip().lstrip("0")


def summarize_fills(rows: list[dict]) -> dict[str, tuple[int, float | None]]:
    """kt00009 행(체결 건별일 수 있음) → 주문번호별 (체결수량 합, 평균 체결가)"""
    acc: dict[str, list[float]] = {}
    for row in rows:
        no = _norm_no(row.get("ord_no"))
        q = parse.qty(row.get("cntr_qty"))
        if not no or q <= 0:
            continue
        a = acc.setdefault(no, [0, 0.0])
        a[0] += q
        a[1] += q * parse.price(row.get("cntr_uv"))
    return {no: (int(q), round(amt / q, 2) if q else None) for no, (q, amt) in acc.items()}


def _open_orders(user_id: int) -> list[KiwoomOrder]:
    with db.new_session() as s:
        return list(s.scalars(select(KiwoomOrder).where(
            KiwoomOrder.user_id == user_id, KiwoomOrder.status.in_(OPEN_STATUSES), KiwoomOrder.ord_no.is_not(None))))


def _apply_fills(order_ids: list[int], fills: dict[str, tuple[int, float | None]]) -> int:
    changed = 0
    with db.new_session() as s:
        for oid in order_ids:
            o = s.get(KiwoomOrder, oid)
            got = fills.get(_norm_no(o.ord_no))
            if not got or got[0] == o.filled_qty:
                continue
            o.filled_qty, o.filled_price = got
            o.status = "FILLED" if o.filled_qty >= o.quantity else "PARTIAL"
            changed += 1
        s.commit()
    return changed


async def sync_orders(r, user_id: int) -> int:
    """접수·일부체결 주문을 키움 당일 체결 현황으로 갱신. 바뀐 주문 수를 반환"""
    opened = await asyncio.to_thread(_open_orders, user_id)
    if not opened:
        return 0
    by_env: dict[str, list[KiwoomOrder]] = {}
    for o in opened:
        by_env.setdefault(o.env, []).append(o)
    changed = 0
    for env, orders in by_env.items():
        creds = await asyncio.to_thread(credentials.get_credentials, user_id, env)
        if creds is None:
            continue
        rows = await trade_api(creds, r).order_status()
        changed += await asyncio.to_thread(_apply_fills, [o.id for o in orders], summarize_fills(rows))
    return changed
