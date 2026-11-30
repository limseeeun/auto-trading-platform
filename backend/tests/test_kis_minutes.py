import httpx
import pytest

from app.history.kis_minutes import KisMinuteClient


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
