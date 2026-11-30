"""실거래 주문 대사(reconciliation): 우리 주문 기록과 키움 당일 주문체결현황(kt00009)을 맞춰 본다

1. UNKNOWN 주문(보냈지만 응답을 못 받음) → 키움 내역에서 같은 종목·방향·수량이고 아직 우리 기록과
   연결되지 않은 주문을 찾아 주문번호를 붙이고 SUBMITTED/PARTIAL/FILLED로 바꾼다.
   UNKNOWN_GRACE_SEC가 지나도 없으면 접수되지 않은 것으로 보고 REJECTED.
2. 접수·일부 체결 주문 → 체결 수량·평균 체결가 갱신 (sync_orders와 같은 일)
3. 어긋남 보고 (자동으로 고치지 않음, 사람이 확인)
   - mismatches: 우리 기록의 체결 수량이 키움보다 많음, 우리는 미체결인데 키움 내역에 없음,
     전날 UNKNOWN이라 오늘 내역으로 확인할 수 없음
   - untracked: 키움에는 있는데 우리 기록에 없는 주문 (키움 앱에서 직접 넣은 주문 등)

kt00009는 당일 내역만 주므로 대사도 당일 주문만 다룬다.
결과는 Redis에 남겨 GET /trading/kiwoom/reconcile 로 볼 수 있다 (Redis가 안 되면 저장만 건너뜀).
"""

import asyncio
import json
import logging
from datetime import datetime, time, timedelta, timezone

from redis.exceptions import RedisError
from sqlalchemy import or_, select

from app import db
from app.kiwoom import parse
from app.kiwoom.client import KST, KiwoomError
from app.trading import broker, credentials
from app.trading.models import KiwoomOrder, KiwoomSetting

log = logging.getLogger("uvicorn.error")

UNKNOWN_GRACE_SEC = 90  # 키움 내역에 늦게 나타날 수 있어서 이만큼은 기다린다
REPORT_KEY = "kiwoom:reconcile:{user_id}"
INTERVAL_SEC = 60


def _today_start() -> datetime:
    return datetime.combine(datetime.now(KST).date(), time.min, tzinfo=KST).astimezone(timezone.utc)


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)  # SQLite는 시간대 없이 돌려준다


def row_side(row: dict) -> str | None:
    """kt00009 행의 매매 구분 (필드 이름이 응답마다 달라 있는 것만 본다). 모르면 None"""
    text = " ".join(str(row.get(k) or "") for k in ("io_tp_nm", "sell_tp_nm", "trde_tp_nm", "ord_tp_nm"))
    if "매수" in text:
        return "buy"
    if "매도" in text:
        return "sell"
    return None


def broker_orders(rows: list[dict]) -> dict[str, dict]:
    """kt00009 행(체결 건별일 수 있음) → 주문번호(앞 0을 뗀 값)별
    {ord_no: 키움이 준 그대로, symbol, side, quantity, filled_qty, filled_price}"""
    fills = broker.summarize_fills(rows)
    out: dict[str, dict] = {}
    for row in rows:
        no = broker._norm_no(row.get("ord_no"))
        if not no or no in out:
            continue
        qty, price = fills.get(no, (0, None))
        out[no] = {
            "ord_no": str(row.get("ord_no")).strip(),
            "symbol": parse.code(row.get("stk_cd")),
            "side": row_side(row),
            "quantity": parse.qty(row.get("ord_qty")),
            "filled_qty": qty,
            "filled_price": price,
        }
    return out


def _status(quantity: int, filled: int) -> str:
    if filled <= 0:
        return "SUBMITTED"
    return "FILLED" if filled >= quantity else "PARTIAL"


def _envs(user_id: int) -> set[str]:
    """대사할 서버: 오늘 주문이나 UNKNOWN 주문이 있는 서버"""
    with db.new_session() as s:
        q = select(KiwoomOrder.env).where(
            KiwoomOrder.user_id == user_id,
            or_(KiwoomOrder.created_at >= _today_start(), KiwoomOrder.status == broker.UNKNOWN),
        )
        return set(s.scalars(q.distinct()))


def _apply(user_id: int, env: str, remote: dict[str, dict], now: datetime) -> dict:
    """DB에 대사 결과 반영 (동기). 바뀐 주문과 어긋남 목록을 돌려준다"""
    report = {"env": env, "resolved": [], "updated": 0, "mismatches": [], "untracked": []}
    today = _today_start()
    with db.new_session() as s:
        local = list(
            s.scalars(
                select(KiwoomOrder)
                .where(
                    KiwoomOrder.user_id == user_id,
                    KiwoomOrder.env == env,
                    or_(KiwoomOrder.created_at >= today, KiwoomOrder.status == broker.UNKNOWN),
                )
                .order_by(KiwoomOrder.id)
            )
        )
        linked = {broker._norm_no(o.ord_no) for o in local if o.ord_no}

        for o in local:
            if o.status != broker.UNKNOWN:
                continue
            if _aware(o.created_at) < today:
                report["mismatches"].append(
                    {
                        "order_id": o.id,
                        "kind": "unknown_old",
                        "message": "전날 주문이라 접수 여부를 확인할 수 없어요. 키움 앱에서 확인해 주세요",
                    }
                )
                continue
            match = next(
                (
                    b
                    for no, b in remote.items()
                    if no not in linked
                    and b["symbol"] == o.symbol
                    and b["quantity"] == o.quantity
                    and b["side"] in (None, o.side)
                ),
                None,
            )
            if match:
                linked.add(broker._norm_no(match["ord_no"]))
                o.ord_no = match["ord_no"]
                o.filled_qty, o.filled_price = match["filled_qty"], match["filled_price"]
                o.status = _status(o.quantity, o.filled_qty)
                o.message = "증권사 내역에서 접수를 확인했어요"
            elif now - _aware(o.created_at) > timedelta(seconds=UNKNOWN_GRACE_SEC):
                o.status = "REJECTED"
                o.message = "증권사 내역에 주문이 없어 접수되지 않은 것으로 처리했어요"
            else:
                continue  # 조금 더 기다린다
            o.reason = {**(o.reason or {}), "reconciled": True}
            report["resolved"].append(o.id)

        for o in local:
            no = broker._norm_no(o.ord_no)
            if not no or o.id in report["resolved"]:
                continue
            b = remote.get(no)
            if b is None:
                if o.status in broker.OPEN_STATUSES:
                    report["mismatches"].append(
                        {
                            "order_id": o.id,
                            "kind": "missing_at_broker",
                            "message": "증권사 오늘 내역에 이 주문이 없어요",
                        }
                    )
                continue
            if o.status in broker.OPEN_STATUSES and b["filled_qty"] > o.filled_qty:
                o.filled_qty, o.filled_price = b["filled_qty"], b["filled_price"]
                o.status = _status(o.quantity, o.filled_qty)
                report["updated"] += 1
            elif o.filled_qty > b["filled_qty"]:
                report["mismatches"].append(
                    {
                        "order_id": o.id,
                        "kind": "filled_qty",
                        "message": f"체결 수량이 달라요: 우리 기록 {o.filled_qty}주, 증권사 {b['filled_qty']}주",
                        "local": o.filled_qty,
                        "broker": b["filled_qty"],
                    }
                )
        report["untracked"] = [b for no, b in remote.items() if no not in linked]
        s.commit()
        report["resolved_orders"] = [broker.to_dict(s.get(KiwoomOrder, oid)) for oid in report["resolved"]]
    return report


async def reconcile_user(r, user_id: int) -> dict:
    """사용자 한 명 대사. 키움 조회가 실패한 서버는 errors에 남긴다"""
    envs = await asyncio.to_thread(_envs, user_id)
    setting = await asyncio.to_thread(broker.load_setting, user_id)
    if setting and setting.enabled:
        envs.add(setting.env)
    now = datetime.now(timezone.utc)
    result = {"user_id": user_id, "checked_at": now.isoformat(), "envs": [], "errors": []}
    for env in sorted(envs):
        creds = await asyncio.to_thread(credentials.get_credentials, user_id, env)
        if creds is None:
            continue
        try:
            rows = await broker.trade_api(creds, r).order_status()
        except KiwoomError as e:
            result["errors"].append({"env": env, "message": f"[{e.code}] {e.message}"})
            continue
        report = await asyncio.to_thread(_apply, user_id, env, broker_orders(rows), now)
        for order in report.pop("resolved_orders"):
            await _alert(r, order)
        result["envs"].append(report)
    try:
        await r.set(REPORT_KEY.format(user_id=user_id), json.dumps(result, ensure_ascii=False), ex=24 * 3600)
    except RedisError:
        pass
    return result


async def last_report(r, user_id: int) -> dict | None:
    try:
        raw = await r.get(REPORT_KEY.format(user_id=user_id))
    except RedisError:
        return None
    return json.loads(raw) if raw else None


async def _alert(r, order: dict) -> None:
    from app.strategy.engine import push_alert

    side = "매수" if order["side"] == "buy" else "매도"
    head = f"[키움 확인] {order['symbol']} {order['quantity']}주 {side}"
    message = (
        f"{head} 주문이 접수되지 않았어요" if order["status"] == "REJECTED" else f"{head} 접수 확인 ({order['status']})"
    )
    alert = {
        "type": "order",
        "user_id": order["user_id"],
        "message": message,
        "order": order,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
    try:
        await push_alert(r, alert)
    except RedisError:
        pass


def _users_to_check() -> list[int]:
    """실거래가 켜져 있거나 UNKNOWN·미체결 주문이 있는 사용자"""
    with db.new_session() as s:
        enabled = set(s.scalars(select(KiwoomSetting.user_id).where(KiwoomSetting.enabled.is_(True))))
        pending = set(
            s.scalars(
                select(KiwoomOrder.user_id).where(
                    or_(
                        KiwoomOrder.status == broker.UNKNOWN,
                        (KiwoomOrder.status.in_(broker.OPEN_STATUSES)) & (KiwoomOrder.created_at >= _today_start()),
                    )
                )
            )
        )
    return sorted(enabled | pending)


async def reconcile_forever(r, interval: float = INTERVAL_SEC) -> None:
    while True:
        await asyncio.sleep(interval)
        try:
            users = await asyncio.to_thread(_users_to_check)
        except Exception:  # noqa: BLE001 - DB가 잠깐 안 돼도 다음 주기에 다시
            log.exception("대사 대상 조회 실패")
            continue
        for uid in users:
            try:
                result = await reconcile_user(r, uid)
                for env in result["envs"]:
                    if env["resolved"] or env["mismatches"]:
                        log.info(
                            "대사 사용자 %s (%s): 확인 %d건, 어긋남 %d건",
                            uid,
                            env["env"],
                            len(env["resolved"]),
                            len(env["mismatches"]),
                        )
            except Exception:  # noqa: BLE001
                log.exception("대사 실패: 사용자 %s", uid)
