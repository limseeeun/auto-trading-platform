"""주문 감사 로그 (app/audit) — SQLite"""

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app import db
from app.audit import log as audit
from app.audit.models import AuditLog
from app.edu import account
from app.edu.models import EduOpenOrder, EduTrade
from app.main import app
from app.overseas.models import OverseasTrade
from app.trading.models import KillSwitch, KiwoomOrder, KiwoomSetting
from tests.conftest import login


def logs(user_id=None):
    with db.new_session() as s:
        q = select(AuditLog).order_by(AuditLog.id)
        if user_id is not None:
            q = q.where(AuditLog.user_id == user_id)
        return list(s.scalars(q))


def actions(user_id=None):
    return [a.action for a in logs(user_id)]


def kiwoom_order(**kw):
    base = dict(user_id=1, env="mock", symbol="005930", side="buy", quantity=3, order_type="limit", price=70000.0,
                status="SUBMITTED", message="주문 접수", reason={})
    return KiwoomOrder(**{**base, **kw})


def test_kiwoom_order_lifecycle(sqlite_db):
    with db.new_session() as s:
        o = kiwoom_order(strategy_id=7)
        s.add(o)
        s.commit()
        o.filled_qty = 1  # 일부 체결 (상태는 그대로)
        s.commit()
        o.status, o.filled_qty, o.filled_price = "FILLED", 3, 70000.0
        s.commit()
        o.message = "메시지만 바뀜"  # 상태·체결 수량이 그대로면 남기지 않는다
        s.commit()
    rows = logs()
    assert [r.action for r in rows] == ["order.created", "order.fill", "order.status"]
    assert rows[0].origin == "strategy" and rows[0].category == "kiwoom" and rows[0].target_id == o.id
    assert rows[0].detail["status"] == "SUBMITTED" and rows[0].detail["quantity"] == 3
    assert rows[2].detail["status"] == {"from": "SUBMITTED", "to": "FILLED"}


def test_blocked_and_manual_orders(sqlite_db):
    with db.new_session() as s:
        s.add(kiwoom_order(status="BLOCKED", message="1회 주문 한도 초과", reason={"blocked": "max_order"}))
        s.commit()
    row = logs()[0]
    assert row.origin == "manual" and row.detail["status"] == "BLOCKED" and row.detail["blocked"] == "max_order"


def test_rollback_drops_audit_too(sqlite_db):
    with db.new_session() as s:
        s.add(kiwoom_order())
        s.flush()
        s.rollback()
    assert logs() == []


def test_paper_orders(sqlite_db):
    with db.new_session() as s:
        o = EduOpenOrder(user_id=2, symbol="000660", side="buy", quantity=5, price=100000)
        s.add(o)
        s.commit()
        s.delete(o)  # 체결·취소·정정 모두 미체결 행을 지운다
        s.commit()
        s.add(EduTrade(user_id=2, symbol="000660", side="buy", quantity=5, price=100000, fee=15, strategy_id=None))
        s.commit()
        s.add(EduOpenOrder(user_id=2, symbol="005930", side="sell", quantity=1, price=80000))
        s.add(EduOpenOrder(user_id=2, symbol="005930", side="sell", quantity=1, price=81000))
        s.commit()
        assert account.cancel_all(s, 2) == 2  # 일괄 삭제는 직접 남긴다
        s.add(OverseasTrade(user_id=2, symbol="AAPL", side="buy", quantity=1, price_cents=19000, fee_cents=10))
        s.commit()
    assert actions(2) == ["paper.open", "paper.closed", "paper.fill", "paper.open", "paper.open", "paper.cancel_all",
                          "overseas.fill"]
    assert logs(2)[5].detail == {"count": 2}


def test_live_settings_and_kill_switch(sqlite_db):
    with db.new_session() as s:
        st = KiwoomSetting(user_id=3, env="mock", enabled=False)
        s.add(st)
        s.commit()
        st.enabled = True
        s.commit()
        st.max_order_amount, st.enabled, st.disabled_reason = 500_000, False, "설정이 바뀌어 다시 활성화가 필요합니다"
        s.commit()
        ks = KillSwitch(user_id=3, active=True)
        s.add(ks)
        s.commit()
        ks.active = False
        s.commit()
    rows = logs(3)
    assert [r.action for r in rows] == ["live.enabled", "live.disabled", "live.settings", "kill_switch.on",
                                        "kill_switch.off"]
    assert rows[1].detail["reason"] == "설정이 바뀌어 다시 활성화가 필요합니다"
    assert rows[2].detail == {"max_order_amount": {"from": 1_000_000, "to": 500_000}}


def test_audit_log_cannot_be_changed(sqlite_db):
    with db.new_session() as s:
        s.add(kiwoom_order())
        s.commit()
        row = s.scalar(select(AuditLog))
        row.action = "tampered"
        with pytest.raises(RuntimeError, match="고치거나 지울 수 없습니다"):
            s.commit()
        s.rollback()
        with pytest.raises(RuntimeError):
            s.delete(s.scalar(select(AuditLog)))
            s.commit()
    assert actions() == ["order.created"]


def test_purge_after_one_year(sqlite_db):
    with db.new_session() as s:
        s.add(kiwoom_order())
        s.add(AuditLog(user_id=1, category="kiwoom", action="order.created", origin="manual",
                       created_at=datetime.now(timezone.utc) - timedelta(days=audit.RETENTION_DAYS + 1)))
        s.commit()
        assert audit.purge_old(s) == 1
    assert len(logs()) == 1


def test_no_secrets_in_detail(sqlite_db):
    with db.new_session() as s:
        s.add(kiwoom_order(reason={"manual": True, "daily": {"loss": 0}}))
        s.commit()
    detail = str(logs()[0].detail)
    assert "app_key" not in detail and "secret" not in detail


@pytest.fixture
def client(sqlite_db, fake_redis, monkeypatch):
    monkeypatch.setattr("app.main.settings.enable_consumer", False)
    monkeypatch.setattr("app.main.settings.kiwoom_execution_ws", False)
    monkeypatch.setattr("app.main.aioredis.from_url", lambda *a, **k: fake_redis)
    with TestClient(app) as c:
        yield c


def test_api_shows_only_my_logs(client):
    login(client, "alice")
    me = client.get("/auth/me").json()["id"]
    with db.new_session() as s:
        s.add(kiwoom_order(user_id=me))
        s.add(kiwoom_order(user_id=me + 100))
        s.commit()
        s.add(EduOpenOrder(user_id=me, symbol="000660", side="buy", quantity=1, price=1000))
        s.commit()
    rows = client.get("/audit/me").json()
    assert [r["action"] for r in rows] == ["paper.open", "order.created"]  # 최근 것부터, 남의 기록 없음
    assert [r["category"] for r in client.get("/audit/me?category=kiwoom").json()] == ["kiwoom"]
    assert client.get("/audit/me?category=bad").status_code == 422
    client.headers.pop("Authorization")
    assert client.get("/audit/me").status_code == 401
