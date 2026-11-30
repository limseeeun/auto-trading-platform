from datetime import date, timedelta

import httpx
import pytest

from app.history.kis_minutes import KisMinuteClient, KisMinuteError


@pytest.mark.asyncio
async def test_kis_minute_replay_parses_and_caches():
    calls = {"token": 0, "minutes": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/oauth2/tokenP":
            calls["token"] += 1
            return httpx.Response(200, json={"access_token": "safe-token", "expires_in": 3600})
        calls["minutes"] += 1
        assert request.headers["tr_id"] == "FHKST03010230"
        return httpx.Response(200, json={
            "rt_cd": "0", "msg1": "정상처리 되었습니다.",
            "output2": [
                {"stck_cntg_hour": "090100", "stck_prpr": "70100", "stck_oprc": "70000",
                 "stck_hgpr": "70200", "stck_lwpr": "69900", "cntg_vol": "15"},
                {"stck_cntg_hour": "090000", "stck_prpr": "70000", "stck_oprc": "70000",
                 "stck_hgpr": "70100", "stck_lwpr": "69900", "cntg_vol": "10"},
            ],
        })

    client = KisMinuteClient("key", "secret", "https://example.test", transport=httpx.MockTransport(handler))
    try:
        rows = await client.minutes("005930")
        again = await client.minutes("005930")
        assert rows is again
        assert [row["price"] for row in rows] == [70000, 70100]
        assert rows[0]["source"] == "kis_replay"
        assert calls == {"token": 1, "minutes": 1}
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_kis_disabled_does_not_call_network():
    client = KisMinuteClient("", "", "https://example.test")
    try:
        assert not client.enabled
        assert await client.replay_quote("005930") is None
        assert await client.fundamentals("005930") is None
        assert await client.kospi_daily() == []
        assert await client.overseas_quote("AAPL") is None
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_kis_overseas_quote_parses_and_caches():
    calls = {"token": 0, "quote": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/oauth2/tokenP":
            calls["token"] += 1
            return httpx.Response(200, json={"access_token": "safe-token", "expires_in": 3600})
        calls["quote"] += 1
        assert request.url.path.endswith("/overseas-price/v1/quotations/price")
        assert request.headers["tr_id"] == "HHDFS00000300"
        assert request.url.params["EXCD"] == "NAS"
        assert request.url.params["SYMB"] == "AAPL"
        return httpx.Response(
            200,
            json={
                "rt_cd": "0",
                "output": {
                    "last": "280.50",
                    "diff": "2.75",
                    "rate": "0.99",
                    "open": "278.00",
                    "high": "281.00",
                    "low": "277.50",
                    "tvol": "123456",
                },
            },
        )

    client = KisMinuteClient("key", "secret", "https://example.test", transport=httpx.MockTransport(handler))
    try:
        result = await client.overseas_quote("AAPL")
        again = await client.overseas_quote("AAPL")
        assert result == again == {
            "symbol": "AAPL",
            "exchange": "NAS",
            "price": 280.5,
            "change": 2.75,
            "change_pct": 0.99,
            "open": 278.0,
            "high": 281.0,
            "low": 277.5,
            "volume": 123456,
            "source": "kis_delayed",
        }
        assert calls == {"token": 1, "quote": 1}
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_kis_overseas_daily_parses_and_caches():
    calls = {"token": 0, "daily": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/oauth2/tokenP":
            calls["token"] += 1
            return httpx.Response(200, json={"access_token": "safe-token", "expires_in": 3600})
        calls["daily"] += 1
        assert request.url.path.endswith("/overseas-price/v1/quotations/dailyprice")
        assert request.headers["tr_id"] == "HHDFS76240000"
        assert request.url.params["BYMD"] == ""  # 기간을 지정하지 않으면 최근 일봉 1회만 조회
        return httpx.Response(
            200,
            json={
                "rt_cd": "0",
                "output2": [
                    {"xymd": "20261128", "open": "278", "high": "282", "low": "277", "clos": "280", "tvol": "10"},
                    {"xymd": "20261127", "open": "275", "high": "279", "low": "274", "clos": "278", "tvol": "20"},
                ],
            },
        )

    client = KisMinuteClient("key", "secret", "https://example.test", transport=httpx.MockTransport(handler))
    try:
        rows = await client.overseas_daily("AAPL")
        again = await client.overseas_daily("AAPL")
        assert rows == again
        assert [row["date"] for row in rows] == ["2026-11-27", "2026-11-28"]
        assert [row["close"] for row in rows] == [278.0, 280.0]
        assert calls == {"token": 1, "daily": 1}
    finally:
        await client.close()


def _weekdays(count: int, last: date) -> list[date]:
    """last부터 과거로 평일 count개 (오래된 날짜부터)"""
    days, day = [], last
    while len(days) < count:
        if day.weekday() < 5:
            days.append(day)
        day -= timedelta(days=1)
    return days[::-1]


def _overseas_daily_client(days: list[date], calls: dict, fail_at: tuple[int, ...] = ()):
    """BYMD(조회 기준일) 이전 일봉을 최신순으로 100개씩 주는 가짜 한국투자 서버.

    페이지 경계가 겹쳐도 중복이 없는지 보려고 기준일 다음 날 일봉도 한 개 함께 준다.
    fail_at에 적힌 순번의 일봉 호출(1부터)은 500으로 실패한다.
    """

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/oauth2/tokenP":
            return httpx.Response(200, json={"access_token": "safe-token", "expires_in": 3600})
        calls["daily"] += 1
        bymd = request.url.params["BYMD"]
        calls["bymd"].append(bymd)
        if calls["daily"] in fail_at:
            return httpx.Response(500, json={})
        page = list(days)
        if bymd:
            limit = date(int(bymd[:4]), int(bymd[4:6]), int(bymd[6:])) + timedelta(days=1)
            page = [day for day in days if day <= limit]
        return httpx.Response(
            200,
            json={
                "rt_cd": "0",
                "output2": [
                    {"xymd": day.strftime("%Y%m%d"), "open": "100", "high": "102", "low": "99",
                     "clos": "101", "tvol": "10"}
                    for day in page[-100:][::-1]
                ],
            },
        )

    client = KisMinuteClient("key", "secret", "https://example.test", transport=httpx.MockTransport(handler))
    client.overseas_page_pause = client.overseas_retry_pause = 0
    return client


@pytest.mark.asyncio
async def test_kis_overseas_daily_pages_back_to_since_without_duplicates():
    days = _weekdays(250, date(2026, 11, 27))
    calls = {"daily": 0, "bymd": []}
    client = _overseas_daily_client(days, calls)
    try:
        rows = await client.overseas_daily("AAPL", "NAS", since=days[20])
        dates = [row["date"] for row in rows]
        assert dates == [day.isoformat() for day in days[20:]]  # 중복 없이 오래된 날짜부터
        assert calls["daily"] == 3 and calls["bymd"][0] == ""
        assert calls["bymd"][1] > calls["bymd"][2]  # 조회 기준일이 점점 과거로 이동

        # 같은 기간, 더 짧은 기간, 기간 없는 요청(최근 100거래일)은 모두 캐시에서 준다
        assert await client.overseas_daily("AAPL", "NAS", since=days[20]) == rows
        assert [row["date"] for row in await client.overseas_daily("AAPL", "NAS", since=days[200])] == dates[180:]
        assert [row["date"] for row in await client.overseas_daily("AAPL", "NAS")] == dates[-100:]
        assert calls["daily"] == 3
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_kis_overseas_daily_stops_when_history_is_exhausted():
    days = _weekdays(150, date(2026, 11, 27))  # 상장한 지 150거래일인 종목
    calls = {"daily": 0, "bymd": []}
    client = _overseas_daily_client(days, calls)
    try:
        rows = await client.overseas_daily("NEW", "NAS", since=date(2023, 1, 1))
        assert [row["date"] for row in rows] == [day.isoformat() for day in days]
        assert calls["daily"] == 3  # 100개 + 50개 + 더 없음 확인
        # 더 과거를 요청해도 다시 조회하지 않는다
        assert len(await client.overseas_daily("NEW", "NAS", since=date(2020, 1, 1))) == 150
        assert calls["daily"] == 3
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_kis_overseas_daily_retries_a_failed_page_once():
    days = _weekdays(250, date(2026, 11, 27))
    calls = {"daily": 0, "bymd": []}
    client = _overseas_daily_client(days, calls, fail_at=(2,))
    try:
        rows = await client.overseas_daily("AAPL", "NAS", since=days[0])
        assert len(rows) == 250
        assert calls["daily"] == 4 and calls["bymd"][1] == calls["bymd"][2]  # 실패한 구간만 다시 조회
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_kis_overseas_daily_keeps_partial_rows_when_later_page_keeps_failing():
    days = _weekdays(250, date(2026, 11, 27))
    calls = {"daily": 0, "bymd": []}
    client = _overseas_daily_client(days, calls, fail_at=(2, 3))
    try:
        rows = await client.overseas_daily("AAPL", "NAS", since=days[0])
        assert [row["date"] for row in rows] == [day.isoformat() for day in days[-100:]]  # 받은 데까지만
        assert calls["daily"] == 3
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_kis_overseas_daily_raises_when_first_page_fails():
    calls = {"daily": 0, "bymd": []}
    client = _overseas_daily_client(_weekdays(250, date(2026, 11, 27)), calls, fail_at=(1,))
    try:
        with pytest.raises(KisMinuteError):
            await client.overseas_daily("AAPL", "NAS", since=date(2024, 1, 1))
        assert calls["daily"] == 1
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_kis_kospi_daily_parses_and_caches():
    calls = {"token": 0, "index": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/oauth2/tokenP":
            calls["token"] += 1
            return httpx.Response(200, json={"access_token": "safe-token", "expires_in": 3600})
        calls["index"] += 1
        assert request.url.path.endswith("/inquire-daily-indexchartprice")
        assert request.headers["tr_id"] == "FHKUP03500100"
        assert request.url.params["FID_INPUT_ISCD"] == "0001"
        return httpx.Response(
            200,
            json={
                "rt_cd": "0",
                "output2": [
                    {"stck_bsop_date": "20261128", "bstp_nmix_prpr": "2550.5"},
                    {"stck_bsop_date": "20261127", "bstp_nmix_prpr": "2500.0"},
                ],
            },
        )

    client = KisMinuteClient("key", "secret", "https://example.test", transport=httpx.MockTransport(handler))
    try:
        rows = await client.kospi_daily()
        again = await client.kospi_daily()
        assert rows == again
        assert [row["close"] for row in rows] == [2500.0, 2550.5]
        assert rows[0]["date"].isoformat() == "2026-11-27"
        assert calls == {"token": 1, "index": 1}
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_kis_fundamentals_parses_and_caches():
    calls = {"token": 0, "fundamentals": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/oauth2/tokenP":
            calls["token"] += 1
            return httpx.Response(200, json={"access_token": "safe-token", "expires_in": 3600})
        calls["fundamentals"] += 1
        assert request.url.path.endswith("/inquire-price")
        assert request.headers["tr_id"] == "FHKST01010100"
        return httpx.Response(
            200,
            json={
                "rt_cd": "0",
                "output": {
                    "hts_avls": "4200000",
                    "per": "18.25",
                    "pbr": "1.42",
                    "w52_hgpr": "88800",
                    "w52_lwpr": "53000",
                },
            },
        )

    client = KisMinuteClient("key", "secret", "https://example.test", transport=httpx.MockTransport(handler))
    try:
        result = await client.fundamentals("005930")
        again = await client.fundamentals("005930")
        assert result == again == {
            "market_cap": 420_000_000_000_000,
            "per": 18.25,
            "pbr": 1.42,
            "high_52w": 88800,
            "low_52w": 53000,
            "source": "kis",
        }
        assert calls == {"token": 1, "fundamentals": 1}
    finally:
        await client.close()
