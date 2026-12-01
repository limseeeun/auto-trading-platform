"""사용자 키움 키 등록 (Vault 저장) — 실제 Vault·키움 대신 conftest의 FakeVault와 tests/kiwoom_fake.py"""

import logging

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.trading import broker, credentials, user_keys
from tests.conftest import login
from tests.kiwoom_fake import FakeKiwoom

APP_KEY = "my-mock-app-key-0001"
SECRET = "my-mock-secret-key-0001"


@pytest.fixture
def client(sqlite_db, fake_redis, monkeypatch):
    fake = FakeKiwoom()
    monkeypatch.setattr("app.main.settings.enable_consumer", False)
    monkeypatch.setattr("app.main.aioredis.from_url", lambda *a, **k: fake_redis)
    monkeypatch.setattr("app.main.settings.kiwoom_execution_ws", False)
    monkeypatch.setattr("app.trading.broker.settings.kiwoom_rest_per_sec", 0)
    monkeypatch.setattr(broker, "transport", fake.transport())
    broker.reset_apis()
    credentials.set_provider(user_keys.provider)
    with TestClient(app) as c:
        login(c)
        c.user_id = c.get("/auth/me").json()["id"]
        yield c
    credentials.reset_provider()
    broker.reset_apis()


def register(client, env="mock", app_key=APP_KEY, secret=SECRET):
    return client.put(f"/trading/kiwoom/keys/{env}", json={"app_key": app_key, "secret_key": secret})


def test_register_saves_to_vault_only(client, caplog):
    caplog.set_level(logging.INFO)
    res = register(client)
    assert res.status_code == 200
    st = res.json()
    assert st["keys"]["mock"]["registered"] is True and st["keys"]["real"]["registered"] is False
    # 응답·로그에 원문이 없다
    assert APP_KEY not in res.text and SECRET not in res.text
    assert APP_KEY not in caplog.text and SECRET not in caplog.text
    # Vault의 사용자·서버별 경로에 저장
    stored = user_keys.vault.store[f"kiwoom/{client.user_id}/mock"]
    assert stored["app_key"] == APP_KEY and stored["secret_key"] == SECRET and stored["registered_at"]
    creds = credentials.get_credentials(client.user_id, "mock")
    assert creds.app_key == APP_KEY and creds.env == "mock"


def test_registered_key_activates_trading(client):
    assert client.post("/trading/kiwoom/activate", json={"confirm": "모의투자를 시작합니다"}).status_code == 400
    register(client)
    res = client.post("/trading/kiwoom/activate", json={"confirm": "모의투자를 시작합니다"})
    assert res.status_code == 200 and res.json()["enabled"] is True  # 등록한 키로 잔고 조회 성공


def test_wrong_key_fails_activation(client):
    register(client, secret="wrong-secret-key-000000")
    res = client.post("/trading/kiwoom/activate", json={"confirm": "모의투자를 시작합니다"})
    assert res.status_code == 400 and "wrong-secret" not in res.text


def test_invalid_format_rejected_without_echo(client):
    for app_key, secret in [("short", SECRET), (APP_KEY, "has space in secret key 01"), (APP_KEY, "한글키" * 8)]:
        res = register(client, app_key=app_key, secret=secret)
        assert res.status_code == 422 and res.json()["detail"]["code"] == "KIWOOM_KEY_INVALID"
        assert secret not in res.text and app_key not in res.text
    # 필드를 빠뜨려도 나머지 키가 에러 응답에 실려 나가지 않는다
    res = client.put("/trading/kiwoom/keys/mock", json={"app_key": APP_KEY})
    assert res.status_code == 422 and APP_KEY not in res.text
    assert client.put("/trading/kiwoom/keys/other", json={"app_key": APP_KEY, "secret_key": SECRET}).status_code == 422
    assert user_keys.vault.store == {}


def test_requires_login(client):
    client.headers.pop("Authorization")
    assert register(client).status_code == 401
    assert client.delete("/trading/kiwoom/keys/mock").status_code == 401


def test_keys_are_per_user_and_per_env(client):
    register(client)
    login(client, "otheruser")
    other = client.get("/auth/me").json()["id"]
    assert client.get("/trading/kiwoom/settings").json()["keys"]["mock"]["registered"] is False
    assert credentials.get_credentials(other, "mock") is None
    assert credentials.get_credentials(client.user_id, "real") is None  # 모의 키는 실전 서버에 쓰이지 않는다


def test_change_or_delete_key_disables_trading(client):
    register(client)
    client.post("/trading/kiwoom/activate", json={"confirm": "모의투자를 시작합니다"})
    st = register(client, secret="my-mock-secret-key-0002").json()
    assert st["enabled"] is False and "다시 활성화" in st["disabled_reason"]
    assert credentials.get_credentials(client.user_id, "mock").secret_key == "my-mock-secret-key-0002"  # 캐시도 갱신

    register(client)
    client.post("/trading/kiwoom/activate", json={"confirm": "모의투자를 시작합니다"})
    res = client.delete("/trading/kiwoom/keys/mock")
    assert res.status_code == 200 and res.json()["enabled"] is False
    assert res.json()["keys"]["mock"]["registered"] is False
    assert f"kiwoom/{client.user_id}/mock" not in user_keys.vault.store
    assert credentials.get_credentials(client.user_id, "mock") is None


def test_other_env_key_change_keeps_trading(client):
    register(client)
    client.post("/trading/kiwoom/activate", json={"confirm": "모의투자를 시작합니다"})
    st = register(client, env="real", app_key="real-app-key-000000001", secret="real-secret-key-0000001").json()
    assert st["enabled"] is True and st["keys"]["real"]["registered"] is True


def test_vault_down(client):
    register(client)
    user_keys.clear_cache()
    user_keys.vault.down = True
    res = register(client)
    assert res.status_code == 503 and res.json()["detail"]["code"] == "KEY_STORE_UNAVAILABLE"
    assert client.delete("/trading/kiwoom/keys/mock").status_code == 503
    assert credentials.get_credentials(client.user_id, "mock") is None  # 읽지 못하면 키 없음


def test_vault_down_never_falls_back_to_team_key(monkeypatch):
    monkeypatch.setattr(credentials.settings, "kiwoom_dev_use_team_key", True)
    monkeypatch.setattr(credentials.platform, "team_env", lambda: "mock")
    monkeypatch.setattr(credentials.platform, "team_credentials",
                        lambda: user_keys.KiwoomCredentials("team-app", "team-secret", "mock"))
    assert user_keys.provider(1, "mock").app_key == "team-app"  # 본인 키가 없으면 개발용 팀 키
    user_keys.save(1, "mock", APP_KEY, SECRET)
    assert user_keys.provider(1, "mock").app_key == APP_KEY  # 본인 키가 우선
    user_keys.clear_cache()
    user_keys.vault.down = True
    assert user_keys.provider(1, "mock") is None  # 본인 키가 있을 수 있으니 팀 키로 바꾸지 않는다


def test_cache_avoids_repeated_vault_calls(monkeypatch):
    user_keys.save(1, "mock", APP_KEY, SECRET)
    calls = []
    read = user_keys.vault.read_path
    monkeypatch.setattr(user_keys.vault, "read_path", lambda p: calls.append(p) or read(p))
    for _ in range(5):
        user_keys.load(1, "mock")
    assert len(calls) == 1


def test_team_key_is_not_shown_as_registered(client, monkeypatch):
    """개발용 팀 키로 주문이 나가도 화면에는 '미등록'이라 본인 키 입력칸이 보여야 한다"""
    monkeypatch.setattr(credentials.settings, "kiwoom_dev_use_team_key", True)
    monkeypatch.setattr(credentials.platform, "team_env", lambda: "mock")
    monkeypatch.setattr(credentials.platform, "team_credentials",
                        lambda: user_keys.KiwoomCredentials("mock-app", "mock-secret", "mock"))
    monkeypatch.setattr(credentials.platform, "team_client", lambda: None)  # 팀 공용 클라이언트 대신 가짜 키움 서버로
    keys = client.get("/trading/kiwoom/settings").json()["keys"]
    assert keys["mock"] == {"registered": False, "key_id": None, "team_key": True}
    assert keys["real"]["team_key"] is False  # 실전 서버에는 팀 키를 쓰지 않는다
    res = client.post("/trading/kiwoom/activate", json={"confirm": "모의투자를 시작합니다"})
    assert res.status_code == 200, res.text  # 주문·활성화는 지금처럼 팀 키로 된다

    keys = register(client).json()["keys"]  # 본인 키를 등록하면 본인 키가 우선
    assert keys["mock"]["registered"] is True and keys["mock"]["team_key"] is False
    assert credentials.get_credentials(client.user_id, "mock").app_key == APP_KEY


def test_key_register_and_delete_are_audited(client):
    from sqlalchemy import select

    from app import db
    from app.audit.models import AuditLog

    register(client)
    client.post("/trading/kiwoom/activate", json={"confirm": "모의투자를 시작합니다"})
    client.delete("/trading/kiwoom/keys/mock")
    with db.new_session() as s:
        rows = list(s.scalars(select(AuditLog).where(AuditLog.user_id == client.user_id).order_by(AuditLog.id)))
    assert [r.action for r in rows] == ["key.registered", "live.enabled", "key.deleted", "live.disabled"]
    key_row = rows[0]
    assert key_row.category == "live" and key_row.origin == "manual"
    assert key_row.detail["env"] == "mock" and len(key_row.detail["key_id"]) == 6
    assert APP_KEY not in str([r.detail for r in rows]) and SECRET not in str([r.detail for r in rows])
