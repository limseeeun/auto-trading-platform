"""사용자 키움 키 조회

이 모듈은 '사용자 ID와 서버로 키를 꺼내는 함수' 하나만 약속한다.

    get_credentials(user_id: int, env: "mock" | "real") -> KiwoomCredentials | None

키 등록·저장(Vault)은 app/trading/user_keys.py. app/main.py가 set_provider(user_keys.provider)로 연결한다.
(provider는 동기 함수, 키가 없으면 None. 키 원문을 로그에 남기지 않기)

본인 키가 없고 KIWOOM_DEV_USE_TEAM_KEY=true면 팀 모의투자 키를 쓴다 (mock 서버만, 개발용).
"""

from collections.abc import Callable

from app.core.config import settings
from app.kiwoom import platform
from app.kiwoom.client import KiwoomCredentials

Provider = Callable[[int, str], KiwoomCredentials | None]


def dev_provider(user_id: int, env: str) -> KiwoomCredentials | None:
    if settings.kiwoom_dev_use_team_key and env == "mock" and platform.team_env() == "mock":
        return platform.team_credentials()
    return None


_provider: Provider = dev_provider


def set_provider(provider: Provider) -> None:
    global _provider
    _provider = provider


def reset_provider() -> None:
    set_provider(dev_provider)


def get_credentials(user_id: int, env: str) -> KiwoomCredentials | None:
    creds = _provider(user_id, env)
    if creds is not None and creds.env != env:
        raise ValueError("요청한 서버와 키의 서버가 다릅니다")  # 실전/모의 키 혼동 방지
    return creds
