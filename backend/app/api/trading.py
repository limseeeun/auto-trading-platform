"""실거래 API (로그인 필요, 본인 것만)

활성화 흐름
  1. PUT  /trading/kiwoom/settings  서버(mock|real)와 한도 설정 → 바꾸면 자동으로 꺼짐
  2. POST /trading/kiwoom/activate  확인 문구 입력 + 키 연결 확인(잔고 조회) → 켜짐
  3. 전략의 account를 "kiwoom"으로 두면 자동매매 엔진이 이 설정으로 주문
  POST /trading/kiwoom/deactivate   언제든 즉시 끄기
  POST /trading/kill-switch         긴급 정지: 내 자동매매 전부 멈춤 (전략 끄기 + 실거래 끄기 + 미체결 취소)

키 등록
  PUT    /trading/kiwoom/keys/{env}  본인 App Key·Secret Key 등록(바꾸기) → Vault에 저장
  DELETE /trading/kiwoom/keys/{env}  삭제. 켜져 있던 서버의 키를 바꾸거나 지우면 실거래가 꺼진다
"""

import asyncio
import json
from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.market import get_quote, kiwoom_limits
from app.audit import log as audit
from app.auth.deps import CurrentUser
from app.core import idempotency
from app.core.errors import ApiError
from app.db import get_session
from app.kiwoom import parse
from app.kiwoom.client import KiwoomError
from app.market import limits as price_limits
from app.market import session as market_session
from app.strategy.engine import push_alert
from app.trading import broker, credentials, kill_switch, reconcile, risk, user_keys
from app.trading.models import KiwoomOrder, KiwoomSetting

router = APIRouter(prefix="/trading/kiwoom", tags=["real-trading"])
kill_router = APIRouter(prefix="/trading/kill-switch", tags=["real-trading"])
SessionDep = Annotated[Session, Depends(get_session)]

CONFIRM_TEXT = {"mock": "모의투자를 시작합니다", "real": "실거래를 시작합니다"}
MAX_ORDER_AMOUNT_CAP = 100_000_000
DAILY_LOSS_CAP = 100_000_000


class SettingsIn(BaseModel):
    env: Literal["mock", "real"] = "mock"
    max_order_amount: int = Field(ge=10_000, le=MAX_ORDER_AMOUNT_CAP)
    daily_loss_limit: int = Field(ge=10_000, le=DAILY_LOSS_CAP)
    # 빠뜨리면 지금 값을 그대로 둔다 (예전 화면 호환)
    max_position_pct: int | None = Field(default=None, ge=1, le=100)
    max_daily_orders: int | None = Field(default=None, ge=1, le=200)


class ActivateIn(BaseModel):
    confirm: str  # 서버별 확인 문구를 그대로 입력


class KeyIn(BaseModel):
    # 길이·형식 검사는 엔드포인트에서 한다.
    # 필드를 빠뜨리면 FastAPI 422가 나머지 입력(키 원문)을 그대로 돌려주므로 기본값을 둔다
    app_key: str = ""
    secret_key: str = ""

    def __repr__(self) -> str:
        return "KeyIn(***)"


class OrderIn(BaseModel):
    symbol: str = Field(pattern=r"^[0-9A-Z]{6}$")
    side: Literal["buy", "sell"]
    quantity: int = Field(ge=1, le=100_000)
    price: int | None = Field(default=None, ge=1)  # 없으면 시장가


class ModifyIn(BaseModel):
    price: int = Field(ge=1)
    quantity: int | None = Field(default=None, ge=1, le=100_000)  # 없으면 남은 수량 전부


class KillSwitchIn(BaseModel):
    cancel_open_orders: bool = True


def _keys(user_id: int) -> dict:
    """서버별 본인 키가 등록됐는지 (실전=주계좌 / 모의투자 계좌). 키 원문은 내보내지 않는다

    team_key: 본인 키가 없어 개발용 팀 모의 키(KIWOOM_DEV_USE_TEAM_KEY)로 주문이 나가는 상태.
    이때 registered는 False라서 화면에 키 입력칸이 그대로 보인다
    """
    out = {}
    for env in ("mock", "real"):
        try:
            creds = credentials.get_credentials(user_id, env)
        except ValueError:  # 키의 서버가 요청과 다름
            creds = None
        team = creds is not None and creds == credentials.dev_provider(user_id, env) \
            and user_keys.load(user_id, env) is None
        own = None if team else creds
        out[env] = {"registered": own is not None, "key_id": own.key_id[:6] if own else None, "team_key": team}
    return out


def _settings_out(st: KiwoomSetting) -> dict:
    return {
        "keys": _keys(st.user_id),
        "env": st.env, "enabled": st.enabled, "max_order_amount": st.max_order_amount,
        "daily_loss_limit": st.daily_loss_limit, "disabled_reason": st.disabled_reason,
        "max_position_pct": st.max_position_pct, "max_daily_orders": st.max_daily_orders,
        "today_order_count": broker.today_order_count(st.user_id),
        "activated_at": st.activated_at.isoformat() if st.activated_at else None,
        "confirm_text": CONFIRM_TEXT[st.env],
    }


def _get_setting(s: Session, user_id: int) -> KiwoomSetting:
    st = s.get(KiwoomSetting, user_id)
    if st is None:
        st = KiwoomSetting(user_id=user_id, env="mock", enabled=False,
                           max_order_amount=1_000_000, daily_loss_limit=100_000,
                           max_position_pct=30, max_daily_orders=20)
        s.add(st)
        s.commit()
        s.refresh(st)
    return st


def _api_for(user_id: int, env: str, r):
    creds = credentials.get_credentials(user_id, env)
    if creds is None:
        raise HTTPException(400, "등록된 키움 키가 없습니다. 먼저 키를 등록하세요")
    return broker.trade_api(creds, r)


@router.get("/settings")
def get_settings(s: SessionDep, user: CurrentUser):
    return _settings_out(_get_setting(s, user["id"]))


@router.put("/settings")
def put_settings(body: SettingsIn, s: SessionDep, user: CurrentUser):
    st = _get_setting(s, user["id"])
    new = (
        body.env, body.max_order_amount, body.daily_loss_limit,
        st.max_position_pct if body.max_position_pct is None else body.max_position_pct,
        st.max_daily_orders if body.max_daily_orders is None else body.max_daily_orders,
    )
    old = (st.env, st.max_order_amount, st.daily_loss_limit, st.max_position_pct, st.max_daily_orders)
    changed = new != old
    st.env, st.max_order_amount, st.daily_loss_limit, st.max_position_pct, st.max_daily_orders = new
    if changed and st.enabled:
        st.enabled = False
        st.disabled_reason = "설정이 바뀌어 다시 활성화가 필요합니다"
    s.commit()
    return _settings_out(st)


@router.post("/activate")
async def activate(body: ActivateIn, request: Request, s: SessionDep, user: CurrentUser):
    st = _get_setting(s, user["id"])
    kill_switch.ensure_inactive(s, user["id"])
    if body.confirm.strip() != CONFIRM_TEXT[st.env]:
        raise HTTPException(400, f"확인 문구가 다릅니다. '{CONFIRM_TEXT[st.env]}'를 입력하세요")
    api = await asyncio.to_thread(_api_for, user["id"], st.env, request.app.state.redis)
    try:
        await api.balance()  # 키·계좌 연결 확인
    except KiwoomError as e:
        raise HTTPException(400, f"키움 연결 확인 실패: [{e.code}] {e.message}") from e
    st.enabled, st.disabled_reason = True, None
    st.activated_at = datetime.now(timezone.utc)
    s.commit()
    return _settings_out(st)


@router.post("/deactivate")
def deactivate(s: SessionDep, user: CurrentUser):
    st = _get_setting(s, user["id"])
    st.enabled, st.disabled_reason = False, "사용자가 정지했습니다"
    s.commit()
    return _settings_out(st)


@router.put("/keys/{env}")
def register_key(env: Literal["mock", "real"], body: KeyIn, s: SessionDep, user: CurrentUser):
    """본인 키움 App Key·Secret Key 등록(바꾸기). Vault에만 저장하고 응답·로그에는 원문을 남기지 않는다"""
    if not (user_keys.valid_key(body.app_key.strip()) and user_keys.valid_key(body.secret_key.strip())):
        raise ApiError(422, "KIWOOM_KEY_INVALID",
                       "키 형식이 올바르지 않아요. 키움에서 받은 App Key·Secret Key를 그대로 붙여 넣으세요")
    try:
        creds = user_keys.save(user["id"], env, body.app_key, body.secret_key)
    except user_keys.VaultUnavailable as e:
        raise ApiError(503, "KEY_STORE_UNAVAILABLE", str(e)) from e
    return _key_changed(s, user["id"], env, "키움 키가 바뀌어 다시 활성화가 필요합니다",
                        "key.registered", {"env": env, "key_id": creds.key_id[:6]})


@router.delete("/keys/{env}")
def delete_key(env: Literal["mock", "real"], s: SessionDep, user: CurrentUser):
    try:
        user_keys.delete(user["id"], env)
    except user_keys.VaultUnavailable as e:
        raise ApiError(503, "KEY_STORE_UNAVAILABLE", str(e)) from e
    return _key_changed(s, user["id"], env, "키움 키를 삭제해 실거래가 꺼졌습니다", "key.deleted", {"env": env})


def _key_changed(s: Session, user_id: int, env: str, reason: str, action: str, detail: dict) -> dict:
    """켜져 있던 서버의 키가 바뀌거나 지워지면 실거래를 끈다 (다시 확인 문구·연결 확인을 거치도록)

    감사 로그에는 등록·삭제 사실과 key_id 앞부분만 남긴다 (키 원문은 남기지 않는다)
    """
    st = _get_setting(s, user_id)
    audit.add(s, user_id, "live", action, origin="manual", detail=detail)
    if st.enabled and st.env == env:
        st.enabled, st.disabled_reason = False, reason
    s.commit()
    return _settings_out(st)


@router.get("/account")
async def account(request: Request, s: SessionDep, user: CurrentUser):
    """키움 계좌 요약 + 보유 종목 + 예수금 + 오늘 손실"""
    st = _get_setting(s, user["id"])
    r = request.app.state.redis
    api = await asyncio.to_thread(_api_for, user["id"], st.env, r)
    try:
        bal, dep = await api.balance(), await api.deposit()
        daily = await risk.daily_loss(r, api, user["id"], st.env)
    except KiwoomError as e:
        raise HTTPException(502, f"키움 조회 실패: [{e.code}] {e.message}") from e
    holdings = [
        {
            "symbol": parse.code(h.get("stk_cd")), "name": (h.get("stk_nm") or "").strip(),
            "quantity": parse.qty(h.get("rmnd_qty")), "sellable": parse.qty(h.get("trde_able_qty")),
            "avg_price": parse.price(h.get("pur_pric")), "price": parse.price(h.get("cur_prc")),
            "eval_amount": parse.to_num(h.get("evlt_amt")), "profit": parse.to_num(h.get("evltv_prft")),
            "profit_rate": parse.to_num(h.get("prft_rt")),
        }
        for h in bal.get("acnt_evlt_remn_indv_tot") or []
    ]
    return {
        "env": st.env,
        "summary": {
            "total_purchase": parse.to_num(bal.get("tot_pur_amt")),
            "total_eval": parse.to_num(bal.get("tot_evlt_amt")),
            "total_profit": parse.to_num(bal.get("tot_evlt_pl")),
            "total_profit_rate": parse.to_num(bal.get("tot_prft_rt")),
            "estimated_assets": parse.to_num(bal.get("prsm_dpst_aset_amt")),
        },
        "cash": {
            "deposit": parse.to_num(dep.get("entr")),
            "orderable": parse.to_num(dep.get("ord_alow_amt")),
            "d2_deposit": parse.to_num(dep.get("d2_entra")),
        },
        "holdings": holdings,
        "today": daily,
    }


@router.post("/orders", status_code=201)
async def create_order(
    body: OrderIn, request: Request, user: CurrentUser,
    idempotency_key: Annotated[str | None, Header(alias=idempotency.HEADER)] = None,
):
    """직접 주문. 자동매매와 같은 위험 제한을 거친다. 막히면 status가 BLOCKED/REJECTED

    장이 닫혀 있으면 409 MARKET_CLOSED, 지정가가 상한가·하한가 밖이면 422 (주문 기록을 남기지 않는다)
    Idempotency-Key 헤더가 있으면 같은 키로 다시 들어온 주문은 키움에 보내지 않고 처음 응답을 돌려준다.
    """
    return await idempotency.run(
        request.app.state.redis, user["id"], "kiwoom_order", idempotency_key, body.model_dump(),
        lambda: _create_order(body, request, user), status_code=201,
    )


async def _create_order(body: OrderIn, request: Request, user: dict) -> dict:
    r = request.app.state.redis
    st = market_session.status()
    if not st["accepting_orders"]:
        raise ApiError(409, "MARKET_CLOSED", market_session.closed_message(st),
                       status=st["status"], next_open_at=st["next_open_at"])
    if body.price is not None:
        _, limits = await kiwoom_limits(request.app.state, body.symbol)
        if bad := price_limits.violation(body.price, limits):
            code, message, data = bad
            raise ApiError(422, code, message, **data)
    ref = body.price
    if ref is None:  # 시장가: 실시간 시세 → 없으면 현재가 조회 (장 마감 후·막 연 종목)
        try:
            raw = await r.hget("price:latest", body.symbol)
        except RedisError:  # 실시간 시세 캐시가 안 되면 현재가 조회로
            raw = None
        if raw:
            ref = json.loads(raw)["price"]
        else:
            q = await get_quote(request.app.state, body.symbol)
            if not q or not q.get("price"):
                raise HTTPException(400, "시장가 주문 기준가를 알 수 없습니다 (현재가가 없어요)")
            ref = q["price"]
    return await broker.place_order(r, user["id"], body.symbol, body.side, body.quantity, ref,
                                    limit_price=body.price, reason={"manual": True})


@router.get("/orders")
async def list_orders(request: Request, s: SessionDep, user: CurrentUser, limit: int = 50, sync: bool = True):
    """주문 내역. sync=true면 키움 체결 현황으로 먼저 갱신"""
    if sync:
        try:
            await broker.sync_orders(request.app.state.redis, user["id"])
        except KiwoomError:
            pass  # 조회 실패해도 저장된 내역은 보여준다
    q = (select(KiwoomOrder).where(KiwoomOrder.user_id == user["id"])
         .order_by(KiwoomOrder.id.desc()).limit(min(limit, 500)))
    s.expire_all()
    return [broker.to_dict(o) for o in s.scalars(q)]


@router.post("/orders/{order_id}/cancel")
async def cancel_order(order_id: int, request: Request, s: SessionDep, user: CurrentUser):
    o = s.get(KiwoomOrder, order_id)
    if not o or o.user_id != user["id"]:
        raise HTTPException(404, "주문을 찾을 수 없습니다")
    if o.status not in broker.OPEN_STATUSES or not o.ord_no:
        raise HTTPException(400, "취소할 수 없는 주문입니다")
    api = await asyncio.to_thread(_api_for, user["id"], o.env, request.app.state.redis)
    try:
        res = await api.cancel(o.ord_no, o.symbol)
    except KiwoomError as e:
        raise HTTPException(400, f"취소 실패: [{e.code}] {e.message}") from e
    o.status = "CANCELLED"  # 일부 체결분은 filled_qty에 남는다
    o.message = str(res.get("return_msg") or "취소 접수")[:300]
    s.commit()
    return broker.to_dict(o)


@router.post("/orders/{order_id}/modify", status_code=201)
async def modify_order(
    order_id: int, body: ModifyIn, request: Request, user: CurrentUser,
    idempotency_key: Annotated[str | None, Header(alias=idempotency.HEADER)] = None,
):
    """미체결 지정가 주문 정정. 키움이 새 주문번호를 만들므로 새 주문을 돌려주고 원래 주문은 MODIFIED가 된다"""
    return await idempotency.run(
        request.app.state.redis, user["id"], "kiwoom_modify", idempotency_key, {"id": order_id, **body.model_dump()},
        lambda: _modify_order(order_id, body, request, user), status_code=201,
    )


def _load_order(user_id: int, order_id: int) -> KiwoomOrder | None:
    from app import db

    with db.new_session() as s:
        o = s.get(KiwoomOrder, order_id)
        return o if o and o.user_id == user_id else None


async def _modify_order(order_id: int, body: ModifyIn, request: Request, user: dict) -> dict:
    o = await asyncio.to_thread(_load_order, user["id"], order_id)
    if o is None:
        raise HTTPException(404, "주문을 찾을 수 없습니다")
    if o.status not in broker.OPEN_STATUSES or not o.ord_no:
        raise ApiError(409, "ORDER_NOT_MODIFIABLE", "이미 체결·취소·정정된 주문이에요. 주문 목록을 새로 고쳐 주세요")
    if o.order_type != "limit":
        raise HTTPException(422, "시장가 주문은 정정할 수 없어요")
    remaining = o.quantity - o.filled_qty
    quantity = remaining if body.quantity is None else body.quantity
    if quantity > remaining:
        raise ApiError(422, "MODIFY_QTY_INCREASE",
                       f"정정할 때는 수량을 늘릴 수 없어요 (남은 수량 {remaining}주). 더 주문하려면 새로 주문하세요",
                       max_quantity=remaining)
    st = market_session.status()
    if not st["accepting_orders"]:
        raise ApiError(409, "MARKET_CLOSED", market_session.closed_message(st),
                       status=st["status"], next_open_at=st["next_open_at"])
    _, limits = await kiwoom_limits(request.app.state, o.symbol)
    if bad := price_limits.violation(body.price, limits):
        code, message, data = bad
        raise ApiError(422, code, message, **data)
    try:
        return await broker.modify_order(request.app.state.redis, o, body.price, quantity)
    except risk.RiskBlocked as e:
        raise ApiError(409, e.code.upper(), e.message) from e
    except KiwoomError as e:
        raise HTTPException(400, f"정정 실패: [{e.code}] {e.message}") from e


# ---------- 대사 ----------
@router.post("/reconcile")
async def reconcile_now(request: Request, user: CurrentUser):
    """지금 키움 당일 주문체결현황과 맞춰 보기 (UNKNOWN 주문 확인, 체결 갱신, 어긋남 보고). 서버도 1분마다 한다"""
    return await reconcile.reconcile_user(request.app.state.redis, user["id"])


@router.get("/reconcile")
async def reconcile_last(request: Request, user: CurrentUser):
    """마지막 대사 결과 (없으면 null)"""
    return await reconcile.last_report(request.app.state.redis, user["id"])


# ---------- 긴급 정지 ----------
@kill_router.get("")
def kill_switch_state(s: SessionDep, user: CurrentUser):
    return kill_switch.state(s, user["id"])


@kill_router.post("")
async def kill_switch_on(body: KillSwitchIn, request: Request, s: SessionDep, user: CurrentUser):
    """긴급 정지 켜기: 전략 전부 끄기 + 실거래 끄기 (+ 미체결 주문 전부 취소)"""
    uid = user["id"]
    result = kill_switch.activate(s, uid, body.cancel_open_orders)
    if body.cancel_open_orders:
        for o in kill_switch.kiwoom_open_orders(s, uid):
            try:
                creds = await asyncio.to_thread(credentials.get_credentials, uid, o.env)
                if creds is None:
                    raise KiwoomError("등록된 키움 키가 없습니다", "-")
                res = await broker.trade_api(creds, request.app.state.redis).cancel(o.ord_no, o.symbol)
            except (KiwoomError, ValueError) as e:
                code, message = (e.code, e.message) if isinstance(e, KiwoomError) else ("-", str(e))
                result["failed_cancels"].append({"order_id": o.id, "message": f"[{code}] {message}"})
                continue
            o.status = "CANCELLED"
            o.message = str(res.get("return_msg") or "긴급 정지로 취소")[:300]
            s.commit()
            result["cancelled"]["kiwoom"] += 1
    await _kill_alert(request, uid, True, f"긴급 정지: 자동매매 {result['strategies_disabled']}개를 멈췄어요")
    return result


@kill_router.delete("")
async def kill_switch_off(request: Request, s: SessionDep, user: CurrentUser):
    """긴급 정지 해제. 전략은 꺼진 채로 남는다"""
    result = kill_switch.deactivate(s, user["id"])
    await _kill_alert(request, user["id"], False, "긴급 정지를 해제했어요. 전략은 하나씩 다시 켜 주세요")
    return result


async def _kill_alert(request: Request, user_id: int, active: bool, message: str) -> None:
    alert = {"type": "kill_switch", "user_id": user_id, "active": active, "message": message,
             "timestamp": datetime.now(timezone.utc).isoformat()}
    try:
        await push_alert(request.app.state.redis, alert)
    except Exception:  # noqa: BLE001 - 알림이 실패해도 긴급 정지는 이미 적용됐다
        pass
