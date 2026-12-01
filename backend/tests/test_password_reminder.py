"""비밀번호 변경 권유 (app/auth/password_age.py, /auth/password/reminder) — 강제 아님, 180일마다 안내"""

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import db
from app.auth import password_age
from app.auth.models import User
from app.main import app
from tests.conftest import login

PW = "password123"
NOW = datetime(2026, 12, 1, tzinfo=timezone.utc)
DAYS = password_age.REMIND_DAYS


def user(created, changed=None, snoozed=None):
    return User(username="u", password_hash="x", created_at=created, password_changed_at=changed,
                password_reminder_snoozed_at=snoozed)


def test_counts_from_signup_when_never_changed():
    assert not password_age.status(user(NOW - timedelta(days=DAYS - 1)), NOW)["due"]
    st = password_age.status(user(NOW - timedelta(days=DAYS)), NOW)
    assert st["due"] and st["days_since_change"] == DAYS


def test_counts_from_last_change():
    u = user(NOW - timedelta(days=400), changed=NOW - timedelta(days=10))
    assert not password_age.status(u, NOW)["due"]


def test_snooze_waits_another_period():
    u = user(NOW - timedelta(days=400), snoozed=NOW - timedelta(days=DAYS - 1))
    assert not password_age.status(u, NOW)["due"]
    u.password_reminder_snoozed_at = NOW - timedelta(days=DAYS)
    assert password_age.status(u, NOW)["due"]


def test_naive_datetimes_from_sqlite():
    u = user((NOW - timedelta(days=DAYS + 1)).replace(tzinfo=None))
    assert password_age.status(u, NOW)["due"]


# ---------- API ----------
@pytest.fixture
def client(sqlite_db, fake_redis, monkeypatch):
    monkeypatch.setattr("app.main.settings.enable_consumer", False)
    monkeypatch.setattr("app.main.settings.kiwoom_execution_ws", False)
    monkeypatch.setattr("app.main.aioredis.from_url", lambda *a, **k: fake_redis)
    with TestClient(app) as c:
        login(c, "alice", PW)
        c.user_id = c.get("/auth/me").json()["id"]
        yield c


def age_account(user_id, days):
    with db.new_session() as s:
        u = s.get(User, user_id)
        u.created_at = datetime.now(timezone.utc) - timedelta(days=days)
        s.commit()


def stored(user_id):
    with db.new_session() as s:
        return s.get(User, user_id)


def test_new_account_not_due(client):
    res = client.get("/auth/password/reminder")
    assert res.status_code == 200 and res.json()["due"] is False


def test_old_account_due_then_snooze(client):
    age_account(client.user_id, DAYS + 5)
    assert client.get("/auth/password/reminder").json()["due"] is True
    assert client.post("/auth/password/reminder/snooze").status_code == 204
    assert client.get("/auth/password/reminder").json()["due"] is False
    assert stored(client.user_id).password_reminder_snoozed_at is not None


def test_changing_password_resets_reminder(client):
    age_account(client.user_id, DAYS + 5)
    client.post("/auth/password/reminder/snooze")
    res = client.post("/auth/password", json={"current_password": PW, "new_password": "new-password-456"})
    assert res.status_code == 200
    u = stored(client.user_id)
    assert u.password_changed_at is not None and u.password_reminder_snoozed_at is None
    st = client.get("/auth/password/reminder").json()
    assert st["due"] is False and st["days_since_change"] == 0


def test_requires_login(client):
    client.cookies.clear()
    assert client.get("/auth/password/reminder").status_code == 401
    assert client.post("/auth/password/reminder/snooze").status_code == 401
