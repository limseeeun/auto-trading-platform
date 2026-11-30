"""달러/원 기준환율 조회와 원화 환산.

공개 기준환율(하루 한 번 갱신)을 10분간 보관한다. 조회에 실패하면 마지막으로 받은 환율을 계속 쓰고,
한 번도 받지 못했으면 (None, None)을 돌려준다. 이때 원화 환산 값은 비워 두고 달러 거래는 그대로 진행한다.
"""

import time

import httpx

RATE_URL = "https://api.frankfurter.dev/v2/rate/USD/KRW"
RATE_TTL = 600

_cache: dict = {"expires": 0.0, "rate": None, "date": None}


async def _fetch() -> tuple[float, str]:
    async with httpx.AsyncClient(timeout=8) as client:
        response = await client.get(RATE_URL)
        response.raise_for_status()
        payload = response.json()
    rate = float(payload["rate"])
    if rate <= 0:
        raise ValueError("환율이 0 이하입니다")
    return rate, str(payload.get("date") or "")


async def usd_krw_rate() -> tuple[float | None, str | None]:
    """(1달러당 원, 기준일). 받지 못했으면 (None, None)"""
    if _cache["expires"] > time.monotonic():
        return _cache["rate"], _cache["date"]
    try:
        rate, rate_date = await _fetch()
    except (httpx.HTTPError, KeyError, TypeError, ValueError):
        # 실패해도 1분 뒤에 다시 시도하고, 그동안은 마지막으로 받은 환율을 쓴다
        _cache["expires"] = time.monotonic() + 60
        return _cache["rate"], _cache["date"]
    _cache.update(expires=time.monotonic() + RATE_TTL, rate=rate, date=rate_date)
    return rate, rate_date


def reset_cache() -> None:
    _cache.update(expires=0.0, rate=None, date=None)


def to_krw(cents: int | float, rate: float | None) -> int | None:
    """센트 단위 달러 금액을 원 단위 정수로. 환율을 모르면 None"""
    if rate is None:
        return None
    return round(cents * rate / 100)
