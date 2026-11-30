"""로그인 시도 제한·계정 잠금 (app/auth/lockout.py) — 가짜 Redis, SQLite"""

import logging
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import select

from app import db
from app.auth import lockout
from app.auth.models import LoginAttempt
from app.main import app

PW = "password123"


@pytest.fixture
def client(sqlite_db, fake_redis, monkeypatch):
    monkeypatch.setattr("app.main.settings.enable_consumer", False)
    monkeypatch.setattr("app.main.settings.kiwoom_execution_ws", False)
    monkeypatch.setattr("app.main.aioredis.from_url", lambda *a, **k: fake_redis)
    with TestClient(app) as c:
        c.post("/auth/register", json={"username": "alice", "password": PW})
        c.redis = fake_redis
        yield c


def login(client, password=PW, username="alice", ip=None):
    headers = {"X-Forwarded-For": ip} if ip else {}
    return client.post("/auth/login", json={"username": username, "password": password}, headers=headers)


def attempts():
    with db.new_session() as s:
        return list(s.scalars(select(LoginAttempt).order_by(LoginAttempt.id)))


def test_five_failures_lock_account(client):
    for _ in range(4):
        assert login(client, "wrong-pass").status_code == 401
    res = login(client, "wrong-pass")  # 5번째 실패에서 잠김
    assert res.status_code == 429
    d = res.json()["detail"]
    assert d["code"] == "LOGIN_LOCKED" and "15분" in d["message"] and d["retry_after"] == lockout.LOCK_SECONDS
    # 잠긴 동안은 맞는 비밀번호도 거절
    res = login(client)
    assert res.status_code == 429 and res.json()["detail"]["code"] == "LOGIN_LOCKED"


def test_lock_expires(client):
    for _ in range(5):
        login(client, "wrong-pass")
    client.portal.call(client.redis.delete, lockout._lock_key("alice"))  # 15분이 지났다고 치고
    assert login(client).status_code == 200


def test_success_resets_failures(client):
    for _ in range(4):
        login(client, "wrong-pass")
    assert login(client).status_code == 200
    for _ in range(4):
        assert login(client, "wrong-pass").status_code == 401  # 다시 처음부터 센다
    assert login(client).status_code == 200


def test_unknown_username_behaves_the_same(client):
    """없는 아이디도 같은 문구·같은 잠금 → 응답으로 아이디가 있는지 알 수 없다"""
    known = login(client, "wrong-pass", "alice").json()
    unknown = login(client, "wrong-pass", "nobody").json()
    assert known == unknown
    for _ in range(4):
        res = login(client, "wrong-pass", "nobody")
    assert res.status_code == 429 and res.json()["detail"]["code"] == "LOGIN_LOCKED"
    assert login(client, PW, "alice").status_code == 200  # 다른 아이디 잠금은 영향 없음


def test_ip_rate_limit(client):
    for i in range(lockout.IP_MAX_ATTEMPTS):
        assert login(client, "wrong-pass", f"user{i}", ip="10.0.0.1").status_code == 401
    res = login(client, PW, "alice", ip="10.0.0.1")
    assert res.status_code == 429 and res.json()["detail"]["code"] == "LOGIN_RATE_LIMITED"
    assert login(client, PW, "alice", ip="10.0.0.2").status_code == 200  # 다른 IP는 괜찮다


def test_attempts_recorded_without_password(client):
    login(client, "wrong-pass", ip="10.0.0.7")
    login(client, ip="10.0.0.7")
    rows = attempts()
    assert [(a.username, a.success, a.reason, a.ip) for a in rows] == [
        ("alice", False, "bad_password", "10.0.0.7"), ("alice", True, "ok", "10.0.0.7")]
    assert rows[1].user_id is not None and rows[0].user_id is None
    assert all("wrong-pass" not in str(vars(a)) and PW not in str(vars(a)) for a in rows)


def test_unknown_username_is_not_stored(client):
    """아이디 칸에 비밀번호를 잘못 넣어도 기록에 남지 않는다"""
    login(client, "wrong-pass", "MySecretPw99")
    for _ in range(5):
        login(client, "wrong-pass")  # alice 잠금 → 잠긴 뒤 시도도 아이디 없이 기록
    login(client)
    rows = attempts()
    assert (rows[0].username, rows[0].reason) == (lockout.UNKNOWN_USER, "unknown_user")
    assert rows[-1].username == lockout.UNKNOWN_USER and rows[-1].reason == "locked"
    assert all("MySecretPw99" not in str(vars(a)) for a in rows)


def test_purge_after_retention(client):
    login(client, "wrong-pass")
    with db.new_session() as s:
        old = LoginAttempt(username="old", ip="1.1.1.1", success=False, reason="bad_password",
                           created_at=datetime.now(timezone.utc) - timedelta(days=lockout.RETENTION_DAYS + 1))
        s.add(old)
        s.commit()
        assert lockout.purge_old(s) == 1
    assert [a.username for a in attempts()] == ["alice"]  # 최근 기록은 남는다


def test_redis_down_does_not_block_login(client, monkeypatch, caplog):
    async def boom(*a, **k):
        raise RedisConnectionError("down")

    for name in ("incr", "ttl", "delete"):
        monkeypatch.setattr(client.redis, name, boom)
    caplog.set_level(logging.WARNING)
    assert login(client).status_code == 200
    assert login(client, "wrong-pass").status_code == 401
    assert "Redis" in caplog.text
