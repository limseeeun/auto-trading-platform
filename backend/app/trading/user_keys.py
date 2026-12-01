"""사용자 키움 App Key·Secret Key 등록 (Vault 저장)

- 저장 위치: Vault KV v2 secret/kiwoom/{user_id}/{env}  (env: mock | real)
  DB·.env·로그에는 키 원문을 남기지 않는다. 화면에는 key_id(해시 앞부분)만 보여 준다
- 앱 시작 시 credentials.set_provider(provider)로 연결 (app/main.py)
- 조회는 주문·체결 감시마다 일어나므로 프로세스 안에서 잠깐(CACHE_SEC) 기억한다. 등록·삭제하면 바로 지운다
- Vault에 연결할 수 없으면 '키 없음'으로 보고 팀 키로 바꿔 쓰지 않는다 (다른 계좌로 주문이 나가지 않게)
"""

import logging
import re
import time
from datetime import datetime, timezone

from app.auth import vault
from app.kiwoom.client import REST_HOSTS, KiwoomCredentials
from app.trading import credentials

log = logging.getLogger("uvicorn.error")
CACHE_SEC = 30.0
KEY_PATTERN = re.compile(r"^[\x21-\x7e]{16,200}$")  # 공백 없는 ASCII (키움 키는 영문·숫자·기호 40자 안팎)

_UNAVAILABLE = object()
_cache: dict[tuple[int, str], tuple[float, object]] = {}


class VaultUnavailable(RuntimeError):
    pass


def _path(user_id: int, env: str) -> str:
    if env not in REST_HOSTS:
        raise ValueError(f"알 수 없는 키움 서버: {env}")
    return f"kiwoom/{int(user_id)}/{env}"


def valid_key(value: str) -> bool:
    return bool(KEY_PATTERN.fullmatch(value))


def _forget(user_id: int, env: str) -> None:
    _cache.pop((user_id, env), None)


def clear_cache() -> None:
    _cache.clear()


def save(user_id: int, env: str, app_key: str, secret_key: str) -> KiwoomCredentials:
    """키를 Vault에 저장한다. 같은 서버에 이미 있으면 바꾼다 (이전 버전은 지운다)"""
    creds = KiwoomCredentials(app_key.strip(), secret_key.strip(), env)
    path = _path(user_id, env)
    if not vault.destroy_path(path):  # KV v2 이전 버전에 옛 키가 남지 않게
        raise VaultUnavailable("키 저장소에 연결할 수 없어요. 잠시 뒤 다시 시도해 주세요")
    data = {"app_key": creds.app_key, "secret_key": creds.secret_key,
            "registered_at": datetime.now(timezone.utc).isoformat()}
    if not vault.write_path(path, data):
        raise VaultUnavailable("키 저장소에 연결할 수 없어요. 잠시 뒤 다시 시도해 주세요")
    _forget(user_id, env)
    log.info("키움 키 등록: user=%s env=%s key_id=%s", user_id, env, creds.key_id)
    return creds


def delete(user_id: int, env: str) -> None:
    if not vault.destroy_path(_path(user_id, env)):
        raise VaultUnavailable("키 저장소에 연결할 수 없어요. 잠시 뒤 다시 시도해 주세요")
    _forget(user_id, env)
    log.info("키움 키 삭제: user=%s env=%s", user_id, env)


def _read(user_id: int, env: str):
    """KiwoomCredentials | None(등록 안 됨) | _UNAVAILABLE(Vault 연결 실패)"""
    hit = _cache.get((user_id, env))
    if hit and time.monotonic() - hit[0] < CACHE_SEC:
        return hit[1]
    data = vault.read_path(_path(user_id, env))
    if data is None:
        log.warning("Vault 연결 실패: user=%s env=%s 키움 키를 읽지 못했습니다", user_id, env)
        return _UNAVAILABLE  # 실패는 기억하지 않는다 (다음 호출에서 다시 시도)
    try:
        value = KiwoomCredentials(data["app_key"], data["secret_key"], env) if data else None
    except (KeyError, TypeError, ValueError):
        log.warning("Vault의 키움 키 형식이 잘못됨: user=%s env=%s", user_id, env)
        value = None
    _cache[(user_id, env)] = (time.monotonic(), value)
    return value


def load(user_id: int, env: str) -> KiwoomCredentials | None:
    """등록된 사용자 키. 없거나 Vault에 연결할 수 없으면 None"""
    value = _read(user_id, env)
    return None if value is _UNAVAILABLE else value


def provider(user_id: int, env: str) -> KiwoomCredentials | None:
    """credentials.set_provider()에 넘기는 함수. 본인 키 → (없으면) 개발용 팀 모의 키"""
    value = _read(user_id, env)
    if value is _UNAVAILABLE:
        return None
    if value is not None:
        return value
    return credentials.dev_provider(user_id, env)
