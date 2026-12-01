import asyncio

from fastapi import APIRouter, Cookie, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.api.strategies import SessionDep
from app.auth import lockout, sessions
from app.auth.deps import CurrentUser
from app.auth.models import User
from app.auth.security import hash_password, verify_password
from app.core.errors import ApiError
from app.edu import account

router = APIRouter(prefix="/auth", tags=["auth"])


class Credentials(BaseModel):
    username: str = Field(min_length=3, max_length=30, pattern=r"^[A-Za-z0-9_]+$")
    password: str = Field(min_length=8, max_length=100)


class LoginIn(BaseModel):
    username: str
    password: str


def _session_response(s, response: Response, user: User) -> dict:
    """로그인 쿠키(접근·리프레시 토큰)를 심는다. 토큰은 응답 본문에 싣지 않는다 (화면 스크립트가 읽지 못하게)"""
    sessions.set_cookies(response, user, sessions.issue(s, user.id))
    return {"username": user.username}


@router.post("/register", status_code=201)
def register(body: Credentials, response: Response, s: SessionDep):
    user = User(username=body.username, password_hash=hash_password(body.password))
    s.add(user)
    try:
        s.commit()
    except IntegrityError as e:
        s.rollback()
        raise HTTPException(409, "이미 사용 중인 아이디입니다") from e
    s.refresh(user)
    account.get_or_create(s, user.id)  # 가입하면 가상계좌(1,000만 원)를 바로 개설
    return _session_response(s, response, user)


def _client_ip(request: Request) -> str:
    # nginx가 넘긴 X-Forwarded-For를 ProxyHeadersMiddleware(app/main.py)가 request.client에 반영한다
    return request.client.host if request.client else "unknown"


def _verify(s, username: str, password: str) -> tuple[User | None, bool]:
    """(비밀번호가 맞으면 사용자, 아이디가 있는지)"""
    user = s.scalar(select(User).where(User.username == username))
    if user and verify_password(password, user.password_hash):
        return user, True
    return None, user is not None


@router.post("/login")
async def login(body: LoginIn, request: Request, response: Response, s: SessionDep):
    """로그인. 같은 아이디로 5번 연속 실패하면 15분 잠금, 같은 IP에서 1분에 20번 넘게 시도하면 잠시 막음 (lockout.py)"""
    r, ip, username = request.app.state.redis, _client_ip(request), body.username
    try:
        await lockout.check(r, username, ip)
    except ApiError as e:
        reason = "locked" if e.code == "LOGIN_LOCKED" else "rate_limited"
        await asyncio.to_thread(lockout.record, s, lockout.UNKNOWN_USER, None, ip, False, reason)
        raise
    user, exists = await asyncio.to_thread(_verify, s, username, body.password)  # PBKDF2는 오래 걸려서 스레드에서
    if user is None:
        # 없는 아이디는 입력값을 남기지 않는다 (아이디 칸에 비밀번호를 잘못 넣는 경우가 많아서)
        await asyncio.to_thread(lockout.record, s, username if exists else lockout.UNKNOWN_USER, None, ip, False,
                                "bad_password" if exists else "unknown_user")
        locked = await lockout.failed(r, username)
        if locked:
            raise ApiError(429, "LOGIN_LOCKED",
                           f"로그인에 {lockout.MAX_FAILURES}번 실패해 계정을 잠시 잠갔어요. "
                           f"{lockout.LOCK_SECONDS // 60}분 뒤 다시 시도해 주세요", retry_after=locked)
        raise HTTPException(401, "아이디 또는 비밀번호가 올바르지 않습니다")
    await asyncio.to_thread(lockout.record, s, username, user.id, ip, True, "ok")
    await lockout.succeeded(r, username)
    return await asyncio.to_thread(_session_response, s, response, user)


RefreshCookie = Cookie(default=None, alias=sessions.REFRESH_COOKIE)


@router.post("/refresh")
def refresh(response: Response, s: SessionDep, refresh_token: str | None = RefreshCookie):
    """접근 토큰이 만료되면 화면이 부른다. 리프레시 토큰을 새 것으로 바꾸고 두 쿠키를 다시 심는다"""
    rotated = sessions.rotate(s, refresh_token)
    if rotated is None:  # 예외로 올리면 쿠키 삭제가 빠지므로 응답을 직접 만든다
        expired = JSONResponse({"detail": "다시 로그인해 주세요"}, status_code=401)
        sessions.clear_cookies(expired)
        return expired
    user, new_refresh = rotated
    sessions.set_cookies(response, user, new_refresh)
    return {"username": user.username}


@router.post("/logout", status_code=204)
def logout(response: Response, s: SessionDep, refresh_token: str | None = RefreshCookie):
    """리프레시 토큰을 폐기하고 쿠키를 지운다 (로그인하지 않았어도 204)"""
    sessions.revoke(s, refresh_token)
    sessions.clear_cookies(response)


@router.get("/me")
def me(user: CurrentUser):
    return user
