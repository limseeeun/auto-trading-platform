"""중복 주문 방지 (Idempotency-Key 헤더)

같은 키로 다시 들어온 주문은 처리하지 않고 처음 응답을 그대로 돌려준다 (더블클릭·네트워크 재시도 대비).

    처음 보는 키        → 처리하고 응답을 24시간 저장
    같은 키, 같은 내용  → 저장한 응답 + 헤더 Idempotent-Replayed: true
    같은 키, 처리 중    → 409 ORDER_IN_PROGRESS
    같은 키, 다른 내용  → 409 IDEMPOTENCY_CONFLICT

- 키는 사용자·API마다 따로 저장한다 (다른 사람이 같은 키를 써도 섞이지 않음)
- 처리 중에 에러(4xx·5xx)가 나면 키를 지운다. 주문이 들어가지 않았으니 같은 키로 다시 시도할 수 있다
- 헤더가 없으면 예전처럼 그냥 처리한다 (모든 화면이 키를 붙이면 필수로 바꾼다)
- Redis가 안 되면 중복 방지 없이 처리한다 (주문 자체를 막지는 않음)
"""

import hashlib
import json
import logging
from collections.abc import Awaitable, Callable

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError

from app.core.errors import ApiError

log = logging.getLogger("uvicorn.error")

HEADER = "Idempotency-Key"
KEY = "idem:{user_id}:{scope}:{key}"
DONE_TTL = 24 * 3600
PENDING_TTL = 60  # 처리 중 표시. 서버가 도중에 죽어도 1분 뒤에는 다시 시도할 수 있다
MAX_KEY_LEN = 100


def fingerprint(payload: dict) -> str:
    return hashlib.sha256(json.dumps(jsonable_encoder(payload), sort_keys=True).encode()).hexdigest()


async def run(
    r,
    user_id: int,
    scope: str,
    key: str | None,
    payload: dict,
    handler: Callable[[], Awaitable[dict]],
    status_code: int = 200,
) -> JSONResponse | dict:
    """handler()를 한 번만 실행. scope는 API 구분 (예: "edu_order"), payload는 요청 내용 (경로 값 포함)"""
    if not key:
        return await handler()
    if len(key) > MAX_KEY_LEN:
        raise HTTPException(422, f"{HEADER}는 {MAX_KEY_LEN}자 이하여야 해요")
    redis_key = KEY.format(user_id=user_id, scope=scope, key=key)
    digest = fingerprint(payload)
    try:
        acquired = await r.set(redis_key, json.dumps({"state": "pending", "hash": digest}), nx=True, ex=PENDING_TTL)
        saved = None if acquired else await r.get(redis_key)
    except RedisError as e:
        log.warning("중복 주문 방지를 건너뜀 (Redis 오류: %s)", e)
        return await handler()

    if saved is not None:
        data = json.loads(saved)
        if data["hash"] != digest:
            raise ApiError(409, "IDEMPOTENCY_CONFLICT", "같은 주문 키로 다른 내용의 주문이 들어왔어요")
        if data["state"] == "pending":
            raise ApiError(409, "ORDER_IN_PROGRESS", "같은 주문을 처리하고 있어요. 잠시 후 다시 확인해 주세요")
        return JSONResponse(data["body"], status_code=data["status"], headers={"Idempotent-Replayed": "true"})
    if not acquired:  # 확인하는 사이 만료됨: 아주 드문 경우라 처리 중으로 보고 다시 시도하게 한다
        raise ApiError(409, "ORDER_IN_PROGRESS", "같은 주문을 처리하고 있어요. 잠시 후 다시 확인해 주세요")

    try:
        body = jsonable_encoder(await handler())
    except BaseException:
        await _forget(r, redis_key)
        raise
    try:
        done = {"state": "done", "hash": digest, "status": status_code, "body": body}
        await r.set(redis_key, json.dumps(done), ex=DONE_TTL)
    except RedisError as e:
        log.warning("주문 응답을 저장하지 못함 (Redis 오류: %s)", e)
    return JSONResponse(body, status_code=status_code)


async def _forget(r, redis_key: str) -> None:
    try:
        await r.delete(redis_key)
    except RedisError:
        pass
