import fakeredis
import pytest

from app import db
from app.auth import security
from app.core.config import settings
from app.trading import user_keys


class FakeVault:
    """사용자 키움 키 저장용 가짜 Vault (KV v2 경로 → 값). down=True면 연결 실패"""

    def __init__(self):
        self.store: dict[str, dict] = {}
        self.down = False

    def read_path(self, path):
        return None if self.down else dict(self.store.get(path, {}))

    def write_path(self, path, data):
        if self.down:
            return False
        self.store[path] = dict(data)
        return True

    def destroy_path(self, path):
        if self.down:
            return False
        self.store.pop(path, None)
        return True


@pytest.fixture(autouse=True)
def isolated_settings(monkeypatch):
    """테스트에서 실제 외부 API를 호출하거나 운영용 비밀값을 사용하지 않는다."""
    security.set_secret("test-secret")
    monkeypatch.setattr(settings, "external_events_enabled", False)
    monkeypatch.setattr(settings, "kiwoom_app_key", "")  # 키움은 가짜 서버(tests/test_stocks.py)로만 시험
    monkeypatch.setattr(settings, "kiwoom_secret_key", "")
    monkeypatch.setattr(settings, "public_data_service_key", "")  # 공공데이터도 전용 Mock 테스트에서만 호출
    monkeypatch.setattr(settings, "kis_app_key", "")  # 한국투자도 tests/test_kis_minutes.py의 가짜 응답으로만
    monkeypatch.setattr(settings, "kis_app_secret", "")
    monkeypatch.setattr(user_keys, "vault", FakeVault())  # 사용자 키움 키도 실제 Vault에 쓰지 않는다
    user_keys.clear_cache()
    yield
    user_keys.clear_cache()


def login(client, username="tester", password="password123"):
    """회원가입(이미 있으면 로그인). 로그인 쿠키는 TestClient가 기억해서 다음 요청에 붙인다"""
    res = client.post("/auth/register", json={"username": username, "password": password})
    if res.status_code == 409:
        res = client.post("/auth/login", json={"username": username, "password": password})
    assert res.status_code in (200, 201), res.text
    return res.json()


def logout(client):
    """로그인 쿠키를 지운다 (로그인 안 한 상태 시험용)"""
    client.cookies.clear()


@pytest.fixture
def sqlite_db():
    """테스트마다 새 SQLite 메모리 DB"""
    db.configure("sqlite+pysqlite:///:memory:")
    db.init_db(retries=1)
    yield
    db.Base.metadata.drop_all(db.engine)
    db.engine = None


@pytest.fixture
def fake_redis():
    return fakeredis.FakeAsyncRedis(decode_responses=True)


@pytest.fixture(autouse=True)
def market_open(monkeypatch):
    """실거래 주문 테스트가 실행 시각에 따라 장 마감으로 막히지 않도록, 평일 정규장 시각으로 고정한다"""
    from datetime import datetime

    from app.kiwoom.client import KST
    from app.market import session as market_session

    now = {"at": datetime(2026, 12, 1, 10, 0, tzinfo=KST)}  # 화요일 10:00
    monkeypatch.setattr(market_session, "now_kst", lambda: now["at"])
    return now
