"""로그인 시도 제한·계정 잠금

- 같은 아이디로 MAX_FAILURES번 연속 실패하면 LOCK_SECONDS 동안 잠근다 (맞는 비밀번호도 거절)
  실패 횟수는 마지막 실패 뒤 FAIL_WINDOW 동안 기억하고, 로그인에 성공하면 지운다
- 같은 IP에서 IP_WINDOW 동안 IP_MAX_ATTEMPTS번 넘게 시도하면 잠시 막는다 (여러 아이디를 돌아가며 시도하는 공격 대비)
- 없는 아이디도 똑같이 세고 잠근다 → 잠금 여부로 아이디가 있는지 알 수 없다
- 카운터·잠금은 Redis(시간이 지나면 저절로 사라짐). Redis 장애 시에는 로그인을 막지 않고 경고만 남긴다
- 시도 기록(LoginAttempt)은 DB에 남기고 RETENTION_DAYS가 지나면 지운다 (개인정보 처리방침: 3개월)
  없는 아이디나 막힌 시도는 입력한 아이디 대신 UNKNOWN_USER로 남긴다 (아이디 칸에 비밀번호를 넣는 실수 대비)
"""

import asyncio
import hashlib
import logging
from datetime import datetime, timedelta, timezone

from redis.exceptions import RedisError
from sqlalchemy import delete

from app import db
from app.auth.models import LoginAttempt
from app.core.errors import ApiError

log = logging.getLogger("uvicorn.error")

MAX_FAILURES = 5
LOCK_SECONDS = 15 * 60
FAIL_WINDOW = 15 * 60
IP_MAX_ATTEMPTS = 20
IP_WINDOW = 60
RETENTION_DAYS = 90
UNKNOWN_USER = "(unknown)"


def _uid(username: str) -> str:
    # Redis 키에 입력값을 그대로 두지 않는다 (아이디 칸에 비밀번호를 넣는 실수 대비)
    return hashlib.sha256(username.encode()).hexdigest()[:24]


def _fail_key(username: str) -> str:
    return f"auth:fail:{_uid(username)}"


def _lock_key(username: str) -> str:
    return f"auth:lock:{_uid(username)}"


def _ip_key(ip: str) -> str:
    return f"auth:ip:{ip}"


def _minutes(seconds: int) -> int:
    return max(1, -(-seconds // 60))  # 올림


async def check(r, username: str, ip: str) -> None:
    """비밀번호를 확인하기 전에 호출. 막아야 하면 ApiError(429)"""
    try:
        n = await r.incr(_ip_key(ip))
        if n == 1:
            await r.expire(_ip_key(ip), IP_WINDOW)
        if n > IP_MAX_ATTEMPTS:
            ttl = await r.ttl(_ip_key(ip))
            raise ApiError(429, "LOGIN_RATE_LIMITED", "로그인 시도가 너무 많아요. 잠시 뒤 다시 시도해 주세요",
                           retry_after=max(ttl, 1))
        ttl = await r.ttl(_lock_key(username))
    except RedisError as e:
        log.warning("로그인 시도 제한 확인 실패 (Redis): %s", type(e).__name__)
        return
    if ttl and ttl > 0:
        raise ApiError(429, "LOGIN_LOCKED",
                       f"로그인에 여러 번 실패해 계정을 잠시 잠갔어요. {_minutes(ttl)}분 뒤 다시 시도해 주세요",
                       retry_after=ttl)


async def failed(r, username: str) -> int | None:
    """실패 1회 기록. 이번 실패로 잠겼으면 잠금 초 수를 돌려준다"""
    try:
        n = await r.incr(_fail_key(username))
        await r.expire(_fail_key(username), FAIL_WINDOW)
        if n >= MAX_FAILURES:
            await r.set(_lock_key(username), 1, ex=LOCK_SECONDS)
            await r.delete(_fail_key(username))
            log.info("로그인 잠금: %s (%d회 연속 실패)", _uid(username), n)
            return LOCK_SECONDS
    except RedisError as e:
        log.warning("로그인 실패 기록 실패 (Redis): %s", type(e).__name__)
    return None


async def succeeded(r, username: str) -> None:
    try:
        await r.delete(_fail_key(username))
    except RedisError as e:
        log.warning("로그인 실패 횟수 초기화 실패 (Redis): %s", type(e).__name__)


def record(s, username: str, user_id: int | None, ip: str, success: bool, reason: str) -> None:
    """시도 기록 (아이디·성공 여부·IP·시각). 비밀번호는 남기지 않는다"""
    s.add(LoginAttempt(username=username[:30], user_id=user_id, ip=ip[:45], success=success, reason=reason))
    s.commit()


def purge_old(s, now: datetime | None = None) -> int:
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(days=RETENTION_DAYS)
    n = s.execute(delete(LoginAttempt).where(LoginAttempt.created_at < cutoff)).rowcount
    s.commit()
    return n or 0


async def purge_forever(every: float = 3600) -> None:
    """보유기간이 지난 로그인 시도 기록을 한 시간마다 지운다"""
    while True:
        try:
            def _run() -> int:
                with db.new_session() as s:
                    return purge_old(s)
            n = await asyncio.to_thread(_run)
            if n:
                log.info("로그인 시도 기록 %d건 삭제 (%d일 경과)", n, RETENTION_DAYS)
        except Exception as e:  # noqa: BLE001 - 정리 실패로 서버가 멈추면 안 된다
            log.warning("로그인 시도 기록 정리 실패: %s", type(e).__name__)
        await asyncio.sleep(every)
