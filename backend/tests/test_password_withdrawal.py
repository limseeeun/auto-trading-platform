"""비밀번호 변경·회원 탈퇴 (app/api/auth.py, app/auth/withdrawal.py) — SQLite, 가짜 Redis, 가짜 Vault"""

import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app import db
from app.audit.models import AuditLog
from app.auth import lockout, sessions, withdrawal
from app.auth.models import LoginAttempt, RefreshToken, User
from app.edu.models import EduAccount
from app.main import app
from app.trading import user_keys
from app.trading.models import KiwoomOrder, KiwoomSetting
from tests.conftest import login

PW = "password123"
NEW = "new-password-456"


@pytest.fixture
def client(sqlite_db, fake_redis, monkeypatch):
    monkeypatch.setattr("app.main.settings.enable_consumer", False)
    monkeypatch.setattr("app.main.settings.kiwoom_execution_ws", False)
    monkeypatch.setattr("app.main.aioredis.from_url", lambda *a, **k: fake_redis)
    with TestClient(app) as c:
        login(c, "alice", PW)
        c.user_id = c.get("/auth/me").json()["id"]
        c.redis = fake_redis
        yield c


def change(client, current=PW, new=NEW):
    return client.post("/auth/password", json={"current_password": current, "new_password": new})


def withdraw(client, password=PW, agreed=True):
    return client.post("/auth/withdraw", json={"password": password, "agreed": agreed})


def count(model, **where):
    with db.new_session() as s:
        q = select(func.count()).select_from(model)
        for k, v in where.items():
            q = q.where(getattr(model, k) == v)
        return s.scalar(q)


# ---------- 비밀번호 변경 ----------
def test_change_password(client):
    res = change(client)
    assert res.status_code == 200 and res.json() == {"username": "alice"}
    assert client.get("/auth/me").status_code == 200  # 지금 브라우저는 계속 로그인
    client.cookies.clear()
    assert client.post("/auth/login", json={"username": "alice", "password": PW}).status_code == 401
    assert client.post("/auth/login", json={"username": "alice", "password": NEW}).status_code == 200
    assert count(AuditLog, action="password.changed") == 1


def test_change_password_logs_out_other_devices(client):
    other_device = client.cookies[sessions.REFRESH_COOKIE]
    change(client)
    mine = client.cookies[sessions.REFRESH_COOKIE]
    client.cookies.clear()
    client.cookies.set(sessions.REFRESH_COOKIE, other_device)
    assert client.post("/auth/refresh").status_code == 401  # 다른 기기는 끊김
    client.cookies.clear()
    client.cookies.set(sessions.REFRESH_COOKIE, mine)
    assert client.post("/auth/refresh").status_code == 200  # 바꾼 브라우저는 그대로


def test_change_password_rejects(client):
    res = change(client, current="wrong-password")
    assert res.status_code == 400 and res.json()["detail"]["code"] == "PASSWORD_INCORRECT"
    res = change(client, new=PW)
    assert res.status_code == 422 and res.json()["detail"]["code"] == "PASSWORD_SAME"
    assert change(client, new="short").status_code == 422  # 8자 미만
    client.cookies.clear()
    assert change(client).status_code == 401  # 로그인 필요


def test_wrong_current_password_counts_toward_lock(client):
    for _ in range(lockout.MAX_FAILURES - 1):
        assert change(client, current="wrong-password").status_code == 400
    res = change(client, current="wrong-password")
    assert res.status_code == 429 and res.json()["detail"]["code"] == "LOGIN_LOCKED"
    assert change(client).status_code == 429  # 잠긴 동안은 맞는 비밀번호도 거절


# ---------- 회원 탈퇴 ----------
def seed_user_data(client):
    """여러 테이블·Redis·Vault에 내 데이터를 만든다"""
    client.post("/strategies", json={"name": "A", "symbol": "005930", "side": "buy",
                                     "conditions": [{"left": {"name": "PRICE"}, "op": ">", "right": 0}]})
    client.put("/trading/kiwoom/keys/mock", json={"app_key": "my-mock-app-key-0001",
                                                  "secret_key": "my-mock-secret-key-0001"})
    with db.new_session() as s:
        s.add(KiwoomOrder(user_id=client.user_id, env="mock", symbol="005930", side="buy", quantity=1,
                          price=70000.0, status="FILLED", message="", reason={}))
        s.commit()
    r, uid = client.redis, client.user_id

    async def seed():
        await r.set(f"idem:{uid}:edu_order:k1", "{}")
        await r.set(f"kiwoom:reconcile:{uid}", "{}")
        await r.set("tm:abc", json.dumps({"id": "abc", "user_id": uid}))
        await r.set("tm:other", json.dumps({"id": "other", "user_id": uid + 1}))
        await r.lpush("alerts", json.dumps({"type": "order", "user_id": uid, "message": "내 주문"}))
        await r.lpush("alerts", json.dumps({"type": "anomaly", "message": "이상거래"}))

    client.portal.call(seed)


def test_withdraw_deletes_everything(client):
    seed_user_data(client)
    uid = client.user_id
    login(client, "bob", PW)  # 다른 사용자 데이터는 남아야 한다
    client.cookies.clear()
    login(client, "alice", PW)
    assert user_keys.vault.store  # Vault에 키가 있다

    res = withdraw(client)
    assert res.status_code == 204
    assert client.get("/auth/me").status_code == 401  # 로그인 쿠키도 지워짐

    with db.new_session() as s:
        assert s.get(User, uid) is None and s.scalar(select(User).where(User.username == "bob"))
    for table in withdrawal.user_tables():
        if table.name in withdrawal.KEEP_TABLES | withdrawal.ANONYMIZE_TABLES:
            continue
        with db.new_session() as s:
            assert s.scalar(select(func.count()).select_from(table).where(table.c.user_id == uid)) == 0, table.name
    assert count(EduAccount) == 1  # bob 계좌만 남음
    assert count(AuditLog, user_id=uid) == 0 and count(AuditLog, user_id=withdrawal.ANONYMOUS_USER_ID) > 0  # 익명화
    assert count(LoginAttempt, user_id=uid) > 0  # 로그인 기록은 처리방침대로 3개월 보관
    assert count(RefreshToken, user_id=uid) == 0
    assert not [k for k in user_keys.vault.store if k.startswith(f"kiwoom/{uid}/")]

    async def redis_state():
        r = client.redis
        return (await r.keys(f"idem:{uid}:*"), await r.get(f"kiwoom:reconcile:{uid}"), await r.get("tm:abc"),
                await r.get("tm:other"), [json.loads(a)["message"] for a in await r.lrange("alerts", 0, -1)])

    idem, report, mine, other, alerts = client.portal.call(redis_state)
    assert idem == [] and report is None and mine is None and other is not None
    assert alerts == ["이상거래"]

    # 같은 아이디로 다시 가입할 수 있고, 예전 데이터는 보이지 않는다
    client.cookies.clear()
    assert client.post("/auth/register", json={"username": "alice", "password": PW}).status_code == 201
    assert client.get("/strategies").json() == []


def test_withdraw_needs_password_and_agreement(client):
    res = withdraw(client, agreed=False)
    assert res.status_code == 422 and res.json()["detail"]["code"] == "WITHDRAW_NOT_AGREED"
    assert client.post("/auth/withdraw", json={"password": PW}).status_code == 422  # 체크 안 보내도 거절
    res = withdraw(client, password="wrong-password")
    assert res.status_code == 400 and res.json()["detail"]["code"] == "PASSWORD_INCORRECT"
    assert client.get("/auth/me").status_code == 200  # 아무것도 지워지지 않음
    client.cookies.clear()
    assert withdraw(client).status_code == 401


def test_withdraw_blocked_while_live_trading(client):
    with db.new_session() as s:
        s.add(KiwoomSetting(user_id=client.user_id, env="mock", enabled=True))
        s.commit()
    res = withdraw(client)
    assert res.status_code == 409 and res.json()["detail"]["code"] == "LIVE_TRADING_ACTIVE"
    with db.new_session() as s:
        s.get(KiwoomSetting, client.user_id).enabled = False
        s.add(KiwoomOrder(user_id=client.user_id, env="mock", symbol="005930", side="buy", quantity=1,
                          price=70000.0, status="SUBMITTED", ord_no="1", message="", reason={}))
        s.commit()
    res = withdraw(client)
    assert res.status_code == 409 and "미체결" in res.json()["detail"]["message"]
    assert count(User, id=client.user_id) == 1


def test_withdraw_stops_if_vault_down(client):
    seed_user_data(client)
    user_keys.vault.down = True
    res = withdraw(client)
    assert res.status_code == 503 and res.json()["detail"]["code"] == "KEY_STORE_UNAVAILABLE"
    assert count(User, id=client.user_id) == 1  # DB는 그대로 (키만 남는 일이 없게)
