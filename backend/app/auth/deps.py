"""로그인 사용자 확인 (httpOnly 쿠키의 접근 토큰, app/auth/sessions.py)"""

from typing import Annotated

from fastapi import Cookie, Depends, HTTPException

from app.auth.security import decode_token

AccessCookie = Annotated[str | None, Cookie(alias="access_token")]


def optional_user(access_token: AccessCookie = None) -> dict | None:
    return decode_token(access_token) if access_token else None


def current_user(access_token: AccessCookie = None) -> dict:
    user = optional_user(access_token)
    if not user:
        raise HTTPException(401, "로그인이 필요합니다")
    return user


CurrentUser = Annotated[dict, Depends(current_user)]
OptionalUser = Annotated[dict | None, Depends(optional_user)]
