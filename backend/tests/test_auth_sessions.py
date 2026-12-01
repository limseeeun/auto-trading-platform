"""httpOnly 쿠키 로그인·리프레시 토큰·로그아웃 (app/auth/sessions.py)"""

from datetime import datetime, timedelta, timezone

import jwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app import db
from app.auth import security, sessions
from app.auth.models import RefreshToken
from app.main import app

PW = "password123"


@pytest.fixture
def client(sqlite_db, fake_redis, monkeypatch):
    monkeypatch.setattr("app.main.settings.enable_consumer", False)
    monkeypatch.setattr("app.main.settings.kiwoom_execution_ws", False)
    monkeypatch.setattr("app.main.aioredis.from_url", lambda *a, **k: fake_redis)
    with TestClient(app) as c:
        yield c


def cookie_headers(res) -> list[str]:
    return res.headers.get_list("set-cookie")


def tokens():
    with db.new_session() as s:
        return list(s.scalars(select(RefreshToken).order_by(RefreshToken.id)))


def test_login_sets_httponly_cookies_not_body(client):
    res = client.post("/auth/register", json={"username": "alice", "password": PW})
    assert res.status_code == 201 and res.json() == {"username": "alice"}
    headers = cookie_headers(res)
    for name in (sessions.ACCESS_COOKIE, sessions.REFRESH_COOKIE):
        h = next(h for h in headers if h.startswith(f"{name}="))
        assert "HttpOnly" in h and "SameSite=strict" in h and "Path=/" in h
    access = client.cookies[sessions.ACCESS_COOKIE]
    exp = jwt.decode(access, options={"verify_signature": False})["exp"]
    assert exp - datetime.now(timezone.utc).timestamp() <= security.ACCESS_MINUTES * 60 + 5  # 15분
    assert client.get("/auth/me").json()["username"] == "alice"


def test_refresh_token_stored_as_hash(client):
    client.post("/auth/register", json={"username": "alice", "password": PW})
    raw = client.cookies[sessions.REFRESH_COOKIE]
    rows = tokens()
    assert len(rows) == 1 and rows[0].token_hash != raw and len(rows[0].token_hash) == 64


def test_refresh_rotates_and_keeps_login(client):
    client.post("/auth/register", json={"username": "alice", "password": PW})
    old = client.cookies[sessions.REFRESH_COOKIE]
    client.cookies.delete(sessions.ACCESS_COOKIE)  # 접근 토큰 만료
    assert client.get("/auth/me").status_code == 401
    res = client.post("/auth/refresh")
    assert res.status_code == 200 and res.json() == {"username": "alice"}
    assert client.cookies[sessions.REFRESH_COOKIE] != old  # 새 리프레시 토큰
    assert client.get("/auth/me").json()["username"] == "alice"
    rows = tokens()
    assert rows[0].revoked_at is not None and rows[1].revoked_at is None


def test_reused_refresh_token_revokes_all(client):
    """이미 쓴(폐기된) 리프레시 토큰이 다시 오면 탈취로 보고 모든 세션을 끊는다"""
    client.post("/auth/register", json={"username": "alice", "password": PW})
    stolen = client.cookies[sessions.REFRESH_COOKIE]
    client.post("/auth/refresh")  # 진짜 사용자가 먼저 회전
    current = client.cookies[sessions.REFRESH_COOKIE]
    age_revoked(sessions.ROTATION_GRACE + 1)  # 여러 탭 유예 시간이 지난 뒤 훔친 토큰이 온다

    client.cookies.clear()
    client.cookies.set(sessions.REFRESH_COOKIE, stolen)
    assert client.post("/auth/refresh").status_code == 401
    client.cookies.clear()
    client.cookies.set(sessions.REFRESH_COOKIE, current)
    assert client.post("/auth/refresh").status_code == 401  # 진짜 사용자 세션도 끊김
    assert all(r.revoked_at is not None for r in tokens())


def age_revoked(seconds):
    """폐기된 리프레시 토큰들의 폐기 시각을 seconds초 전으로 돌린다"""
    with db.new_session() as s:
        for r in s.scalars(select(RefreshToken).where(RefreshToken.revoked_at.is_not(None))):
            r.revoked_at = datetime.now(timezone.utc) - timedelta(seconds=seconds)
        s.commit()


def test_two_tabs_refresh_at_once(client):
    """탭 두 개가 같은 리프레시 토큰으로 거의 동시에 재발급해도 로그아웃되지 않는다"""
    client.post("/auth/register", json={"username": "alice", "password": PW})
    shared = client.cookies[sessions.REFRESH_COOKIE]
    tab1 = client.post("/auth/refresh")
    client.cookies.clear()
    client.cookies.set(sessions.REFRESH_COOKIE, shared)  # 두 번째 탭은 아직 예전 토큰을 보냈다
    tab2 = client.post("/auth/refresh")
    assert tab1.status_code == tab2.status_code == 200
    assert client.get("/auth/me").json()["username"] == "alice"
    live = [r for r in tokens() if r.revoked_at is None]
    assert len(live) == 2  # 두 탭이 받은 새 토큰 모두 살아 있다


def test_logout_token_gets_no_grace(client):
    """로그아웃으로 폐기된 토큰은 유예 없이 거절하지만, 다른 기기의 로그인은 끊지 않는다"""
    client.post("/auth/register", json={"username": "alice", "password": PW})
    raw = client.cookies[sessions.REFRESH_COOKIE]
    client.post("/auth/logout")
    client.cookies.clear()
    client.post("/auth/login", json={"username": "alice", "password": PW})  # 다른 기기에서 로그인
    other = client.cookies[sessions.REFRESH_COOKIE]
    client.cookies.clear()
    client.cookies.set(sessions.REFRESH_COOKIE, raw)
    assert client.post("/auth/refresh").status_code == 401
    client.cookies.clear()
    client.cookies.set(sessions.REFRESH_COOKIE, other)
    assert client.post("/auth/refresh").status_code == 200


def test_expired_or_missing_refresh_token(client):
    assert client.post("/auth/refresh").status_code == 401
    client.post("/auth/register", json={"username": "alice", "password": PW})
    with db.new_session() as s:
        for r in s.scalars(select(RefreshToken)):
            r.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        s.commit()
    res = client.post("/auth/refresh")
    assert res.status_code == 401 and res.json()["detail"] == "다시 로그인해 주세요"
    assert any(h.startswith(f"{sessions.REFRESH_COOKIE}=") and "Max-Age=0" in h for h in cookie_headers(res))


def test_logout_revokes_and_clears(client):
    client.post("/auth/register", json={"username": "alice", "password": PW})
    raw = client.cookies[sessions.REFRESH_COOKIE]
    res = client.post("/auth/logout")
    assert res.status_code == 204
    assert client.get("/auth/me").status_code == 401
    assert tokens()[0].revoked_at is not None
    client.cookies.set(sessions.REFRESH_COOKIE, raw)
    assert client.post("/auth/refresh").status_code == 401  # 로그아웃한 토큰으로는 다시 못 들어온다
    assert client.post("/auth/logout").status_code == 204  # 로그인 안 했어도 괜찮다


def test_bearer_header_no_longer_accepted(client):
    """토큰은 쿠키로만 받는다 (예전 Authorization 헤더 방식은 쓰지 않음)"""
    client.post("/auth/register", json={"username": "alice", "password": PW})
    access = client.cookies[sessions.ACCESS_COOKIE]
    client.cookies.clear()
    assert client.get("/auth/me", headers={"Authorization": f"Bearer {access}"}).status_code == 401


def test_refresh_token_cannot_be_used_as_access(client):
    client.post("/auth/register", json={"username": "alice", "password": PW})
    forged = jwt.encode({"sub": "1", "name": "alice", "typ": "refresh",
                         "exp": datetime.now(timezone.utc) + timedelta(minutes=5)}, "test-secret", algorithm="HS256")
    client.cookies.clear()
    client.cookies.set(sessions.ACCESS_COOKIE, forged)
    assert client.get("/auth/me").status_code == 401


def test_websocket_uses_cookie_not_query(client):
    from app.api import ws as ws_api

    seen = []
    original = ws_api.decode_token
    ws_api.decode_token = lambda t: seen.append(t) or original(t)
    try:
        client.post("/auth/register", json={"username": "alice", "password": PW})
        with client.websocket_connect("/ws/alerts"):
            pass
    finally:
        ws_api.decode_token = original
    assert seen == [client.cookies[sessions.ACCESS_COOKIE]]
