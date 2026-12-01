"""로그인 세션: httpOnly 쿠키 + 리프레시 토큰

- 접근 토큰(JWT, 15분)과 리프레시 토큰(무작위 값, 7일)을 httpOnly 쿠키로만 준다
  → 화면 스크립트가 토큰을 읽을 수 없어서, XSS가 생겨도 토큰을 훔쳐 가지 못한다
- SameSite=Strict: 다른 사이트에서 보낸 요청에는 쿠키가 붙지 않는다 (CSRF 방어). 화면과 API는 같은 주소(/api)
- 리프레시 토큰은 DB에 SHA-256 해시만 둔다. 쓸 때마다 새 토큰으로 바꾸고(회전) 예전 것은 폐기한다
  이미 새 토큰으로 바뀐(회전된) 토큰이 다시 오면 탈취로 보고 그 사용자의 리프레시 토큰을 모두 폐기한다
  로그아웃·비밀번호 변경으로 폐기된 토큰은 거절만 한다
  단, 회전된 지 ROTATION_GRACE초 안이면 탭 여러 개가 동시에 재발급한 것으로 보고 새 토큰을 하나 더 준다
  (탭들은 같은 쿠키를 써서 접근 토큰이 동시에 만료되고, 거의 같은 순간에 같은 리프레시 토큰을 보낸다)
- 로그아웃하면 리프레시 토큰을 폐기하고 쿠키를 지운다. 접근 토큰은 짧아서(15분) 따로 폐기하지 않는다
"""

import hashlib
import logging
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import Response
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app.auth.models import RefreshToken, User
from app.auth.security import ACCESS_MINUTES, create_token
from app.core.config import settings

log = logging.getLogger("uvicorn.error")

ACCESS_COOKIE = "access_token"
REFRESH_COOKIE = "refresh_token"
REFRESH_DAYS = 7
ROTATION_GRACE = 30  # 초


def _hash(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)  # SQLite는 시간대를 잃는다


def issue(s: Session, user_id: int) -> str:
    """새 리프레시 토큰 (원문). 이 사용자의 만료된 토큰은 정리한다"""
    s.execute(delete(RefreshToken).where(RefreshToken.user_id == user_id, RefreshToken.expires_at < _now())
              .execution_options(synchronize_session=False))
    raw = secrets.token_urlsafe(48)
    s.add(RefreshToken(user_id=user_id, token_hash=_hash(raw), expires_at=_now() + timedelta(days=REFRESH_DAYS)))
    s.commit()
    return raw


def revoke_all(s: Session, user_id: int) -> int:
    """이 사용자의 리프레시 토큰을 모두 폐기 (탈취 의심·비밀번호 변경·탈퇴)"""
    n = s.execute(
        update(RefreshToken).where(RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=_now(), revoked_reason="all").execution_options(synchronize_session=False)
    ).rowcount
    s.commit()
    return n or 0


def rotate(s: Session, raw: str | None) -> tuple[User, str] | None:
    """리프레시 토큰을 새 것으로 바꾼다. 쓸 수 없는 토큰이면 None"""
    if not raw:
        return None
    row = s.scalar(select(RefreshToken).where(RefreshToken.token_hash == _hash(raw)))
    if row is None:
        return None
    if row.revoked_at is not None:
        just_rotated = row.revoked_reason == "rotated" and _now() - _aware(row.revoked_at) <= timedelta(
            seconds=ROTATION_GRACE)
        user = s.get(User, row.user_id) if just_rotated else None
        if user is not None:  # 다른 탭이 방금 바꾼 토큰 → 이 탭에도 새 토큰
            return user, issue(s, user.id)
        if row.revoked_reason == "rotated":  # 이미 새 토큰으로 바뀐 토큰이 또 옴 → 탈취
            log.warning("회전된 리프레시 토큰 재사용: user=%s → 모든 세션 폐기", row.user_id)
            revoke_all(s, row.user_id)
        # 로그아웃·비밀번호 변경으로 폐기된 토큰은 거절만 한다
        # (여기서 모두 끊으면, 옛 토큰을 가진 사람이 비밀번호를 바꾼 사용자의 새 로그인까지 끊을 수 있다)
        return None
    if _aware(row.expires_at) <= _now():
        return None
    user = s.get(User, row.user_id)
    if user is None:
        return None
    row.revoked_at, row.revoked_reason = _now(), "rotated"
    s.commit()
    return user, issue(s, user.id)


def revoke(s: Session, raw: str | None) -> None:
    if not raw:
        return
    s.execute(
        update(RefreshToken).where(RefreshToken.token_hash == _hash(raw), RefreshToken.revoked_at.is_(None))
        .values(revoked_at=_now(), revoked_reason="logout").execution_options(synchronize_session=False)
    )
    s.commit()


def _cookie(response: Response, name: str, value: str, max_age: int) -> None:
    response.set_cookie(name, value, max_age=max_age, httponly=True, secure=settings.cookie_secure,
                        samesite="strict", path="/")


def set_cookies(response: Response, user: User, refresh: str) -> None:
    _cookie(response, ACCESS_COOKIE, create_token(user.id, user.username), ACCESS_MINUTES * 60)
    _cookie(response, REFRESH_COOKIE, refresh, REFRESH_DAYS * 24 * 3600)


def clear_cookies(response: Response) -> None:
    for name in (ACCESS_COOKIE, REFRESH_COOKIE):
        response.delete_cookie(name, path="/", httponly=True, secure=settings.cookie_secure, samesite="strict")
