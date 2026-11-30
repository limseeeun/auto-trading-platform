"""한국투자 Open API 과거 분봉을 교육용 시세처럼 재생한다.

주문 API는 사용하지 않는다. 최근 거래일의 1분봉을 받아 5초마다 다음 봉으로
이동시키므로 여러 사용자가 같은 재생 시세로 안전하게 가상 매매할 수 있다.
"""

import asyncio
import time
from datetime import date, timedelta

import httpx

OVERSEAS_DAILY_PAGE = 100  # 한국투자 해외주식 기간별시세가 한 번에 주는 최대 일봉 수
OVERSEAS_DAILY_MAX_PAGES = 12  # 한 종목에 이어서 조회하는 최대 횟수 (약 4년 반)


class KisMinuteError(RuntimeError):
    pass


class KisMinuteClient:
    def __init__(self, app_key: str, app_secret: str, base_url: str, interval: float = 5.0,
                 transport: httpx.AsyncBaseTransport | None = None, redis=None):
        self.app_key = app_key.strip()
        self.app_secret = app_secret.strip()
        self.interval = max(1.0, interval)
        self.client = httpx.AsyncClient(base_url=base_url.rstrip("/"), timeout=20, transport=transport)
        self._token: tuple[float, str] | None = None
        self._cache: dict[str, tuple[float, list[dict]]] = {}
        self._fundamentals_cache: dict[str, tuple[float, dict]] = {}
        self._index_cache: tuple[float, list[dict]] | None = None
        self._overseas_cache: dict[str, tuple[float, dict]] = {}
        self._overseas_daily_cache: dict[str, dict] = {}
        self._overseas_daily_locks: dict[str, asyncio.Lock] = {}
        self.overseas_page_pause = 0.1  # 이어서 조회할 때 호출 사이 간격(초). 초당 호출 제한을 넘지 않게 한다
        self.overseas_retry_pause = 1.0  # 이어서 조회하다 실패했을 때 한 번 더 시도하기 전 대기(초)
        self.redis = redis

    @property
    def enabled(self) -> bool:
        return bool(self.app_key and self.app_secret)

    async def close(self) -> None:
        await self.client.aclose()

    async def _access_token(self) -> str:
        if self._token and self._token[0] > time.monotonic():
            return self._token[1]
        if self.redis is not None:
            shared = await self.redis.get("kis:access_token")
            if shared:
                self._token = (time.monotonic() + 60, shared)
                return shared
        try:
            response = await self.client.post("/oauth2/tokenP", json={
                "grant_type": "client_credentials", "appkey": self.app_key, "appsecret": self.app_secret,
            })
            response.raise_for_status()
            payload = response.json()
            token = payload["access_token"]
            ttl = max(60, int(payload.get("expires_in", 86400)) - 60)
        except (httpx.HTTPError, ValueError, KeyError) as exc:
            raise KisMinuteError(f"한국투자 인증 실패: {exc}") from exc
        self._token = (time.monotonic() + ttl, token)
        if self.redis is not None:
            await self.redis.set("kis:access_token", token, ex=ttl)
        return token

    async def _request_day(self, symbol: str, day: date) -> list[dict]:
        token = await self._access_token()
        try:
            response = await self.client.get(
                "/uapi/domestic-stock/v1/quotations/inquire-time-dailychartprice",
                headers={
                    "authorization": f"Bearer {token}", "appkey": self.app_key,
                    "appsecret": self.app_secret, "tr_id": "FHKST03010230", "custtype": "P",
                },
                params={
                    "FID_COND_MRKT_DIV_CODE": "J", "FID_INPUT_ISCD": symbol,
                    "FID_INPUT_DATE_1": day.strftime("%Y%m%d"), "FID_INPUT_HOUR_1": "153000",
                    "FID_PW_DATA_INCU_YN": "Y", "FID_FAKE_TICK_INCU_YN": "N",
                },
            )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise KisMinuteError(f"한국투자 분봉 조회 실패: {exc}") from exc
        if str(payload.get("rt_cd")) != "0":
            raise KisMinuteError(payload.get("msg1") or "한국투자 분봉 응답 오류")
        rows = []
        for raw in payload.get("output2") or []:
            try:
                hhmmss = str(raw.get("stck_cntg_hour") or "").zfill(6)
                rows.append({
                    "timestamp": f"{day.isoformat()}T{hhmmss[:2]}:{hhmmss[2:4]}:{hhmmss[4:]}",
                    "price": float(raw["stck_prpr"]),
                    "open": float(raw.get("stck_oprc") or raw["stck_prpr"]),
                    "high": float(raw.get("stck_hgpr") or raw["stck_prpr"]),
                    "low": float(raw.get("stck_lwpr") or raw["stck_prpr"]),
                    "volume": int(float(raw.get("cntg_vol") or 0)),
                    "price_date": day.isoformat(), "source": "kis_replay",
                })
            except (KeyError, TypeError, ValueError):
                continue
        return sorted(rows, key=lambda row: row["timestamp"])

    async def minutes(self, symbol: str) -> list[dict]:
        cached = self._cache.get(symbol)
        if cached and cached[0] > time.monotonic():
            return cached[1]
        day = date.today()
        rows = []
        for offset in range(8):
            rows = await self._request_day(symbol, day - timedelta(days=offset))
            if rows:
                break
        if not rows:
            raise KisMinuteError("최근 거래일 분봉이 없습니다")
        self._cache[symbol] = (time.monotonic() + 600, rows)
        return rows

    async def fundamentals(self, symbol: str) -> dict | None:
        """국내주식 현재가 조회에서 시가총액·PER/PBR·52주 최고/최저를 받는다."""
        if not self.enabled:
            return None
        cached = self._fundamentals_cache.get(symbol)
        if cached and cached[0] > time.monotonic():
            return dict(cached[1])
        token = await self._access_token()
        try:
            response = await self.client.get(
                "/uapi/domestic-stock/v1/quotations/inquire-price",
                headers={
                    "authorization": f"Bearer {token}",
                    "appkey": self.app_key,
                    "appsecret": self.app_secret,
                    "tr_id": "FHKST01010100",
                    "custtype": "P",
                },
                params={"FID_COND_MRKT_DIV_CODE": "J", "FID_INPUT_ISCD": symbol},
            )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise KisMinuteError(f"한국투자 종목 기본정보 조회 실패: {exc}") from exc
        if str(payload.get("rt_cd")) != "0":
            raise KisMinuteError(payload.get("msg1") or "한국투자 종목 기본정보 응답 오류")
        raw = payload.get("output") or {}

        def number(key: str) -> float | None:
            try:
                value = float(str(raw.get(key) or "0").replace(",", ""))
                return value if value else None
            except (TypeError, ValueError):
                return None

        market_cap = number("hts_avls")
        result = {
            "market_cap": market_cap * 100_000_000 if market_cap is not None else None,
            "per": number("per"),
            "pbr": number("pbr"),
            "high_52w": number("w52_hgpr"),
            "low_52w": number("w52_lwpr"),
            "source": "kis",
        }
        self._fundamentals_cache[symbol] = (time.monotonic() + 3600, result)
        return dict(result)

    async def kospi_daily(self, days: int = 40) -> list[dict]:
        """한국투자 업종기간별시세 API로 KOSPI(0001) 최근 일봉을 조회한다."""
        if not self.enabled:
            return []
        if self._index_cache and self._index_cache[0] > time.monotonic():
            return list(self._index_cache[1])
        token = await self._access_token()
        end = date.today()
        start = end - timedelta(days=max(days, 35) + 10)
        try:
            response = await self.client.get(
                "/uapi/domestic-stock/v1/quotations/inquire-daily-indexchartprice",
                headers={
                    "authorization": f"Bearer {token}",
                    "appkey": self.app_key,
                    "appsecret": self.app_secret,
                    "tr_id": "FHKUP03500100",
                    "custtype": "P",
                },
                params={
                    "FID_COND_MRKT_DIV_CODE": "U",
                    "FID_INPUT_ISCD": "0001",
                    "FID_INPUT_DATE_1": start.strftime("%Y%m%d"),
                    "FID_INPUT_DATE_2": end.strftime("%Y%m%d"),
                    "FID_PERIOD_DIV_CODE": "D",
                },
            )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise KisMinuteError(f"한국투자 KOSPI 지수 조회 실패: {exc}") from exc
        if str(payload.get("rt_cd")) != "0":
            raise KisMinuteError(payload.get("msg1") or "한국투자 KOSPI 지수 응답 오류")
        rows = []
        for raw in payload.get("output2") or []:
            try:
                raw_date = str(raw["stck_bsop_date"])
                rows.append(
                    {
                        "date": date.fromisoformat(f"{raw_date[:4]}-{raw_date[4:6]}-{raw_date[6:]}"),
                        "close": float(raw["bstp_nmix_prpr"]),
                    }
                )
            except (KeyError, TypeError, ValueError):
                continue
        rows.sort(key=lambda row: row["date"])
        self._index_cache = (time.monotonic() + 600, rows)
        return list(rows)

    async def overseas_quote(self, symbol: str, exchange: str = "NAS") -> dict | None:
        """한국투자 해외주식 현재체결가(지연 시세)를 조회한다."""
        if not self.enabled:
            return None
        key = f"{exchange}:{symbol}"
        cached = self._overseas_cache.get(key)
        if cached and cached[0] > time.monotonic():
            return dict(cached[1])
        token = await self._access_token()
        try:
            response = await self.client.get(
                "/uapi/overseas-price/v1/quotations/price",
                headers={
                    "authorization": f"Bearer {token}",
                    "appkey": self.app_key,
                    "appsecret": self.app_secret,
                    "tr_id": "HHDFS00000300",
                    "custtype": "P",
                },
                params={"AUTH": "", "EXCD": exchange, "SYMB": symbol},
            )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise KisMinuteError(f"한국투자 해외주식 조회 실패: {exc}") from exc
        if str(payload.get("rt_cd")) != "0":
            raise KisMinuteError(payload.get("msg1") or "한국투자 해외주식 응답 오류")
        raw = payload.get("output") or {}

        def number(*keys: str) -> float:
            for name in keys:
                try:
                    value = str(raw.get(name) or "").replace(",", "").strip()
                    if value:
                        return float(value)
                except (TypeError, ValueError):
                    continue
            return 0.0

        result = {
            "symbol": symbol,
            "exchange": exchange,
            "price": number("last", "ovrs_nmix_prpr"),
            "change": number("diff", "ovrs_nmix_prdy_vrss"),
            "change_pct": number("rate", "prdy_ctrt"),
            "open": number("open"),
            "high": number("high"),
            "low": number("low"),
            "volume": int(number("tvol", "acml_vol")),
            "source": "kis_delayed",
        }
        self._overseas_cache[key] = (time.monotonic() + 30, result)
        return dict(result)

    async def overseas_daily(self, symbol: str, exchange: str = "NAS", since: date | None = None) -> list[dict]:
        """한국투자 해외주식 일봉을 오래된 날짜부터 반환한다.

        since가 없으면 최근 약 100거래일(1회 조회)만 반환한다.
        since가 있으면 그 날짜가 포함될 때까지 과거로 이어서 조회하고, 그 날짜 이후 일봉을 반환한다.
        """
        if not self.enabled:
            return []
        key = f"{exchange}:{symbol}"
        lock = self._overseas_daily_locks.setdefault(key, asyncio.Lock())
        async with lock:  # 같은 종목을 동시에 요청해도 이어 조회는 한 번만 한다
            entry = self._overseas_daily_cache.get(key)
            if not entry or entry["expires"] <= time.monotonic() or not self._covers(entry, since):
                entry = await self._load_overseas_daily(symbol, exchange, since)
                self._overseas_daily_cache[key] = entry
        rows = entry["rows"]
        if since is None:
            return list(rows[-OVERSEAS_DAILY_PAGE:])
        floor = since.isoformat()
        return [row for row in rows if row["date"] >= floor]

    @staticmethod
    def _covers(entry: dict, since: date | None) -> bool:
        """보관 중인 일봉이 요청한 기간을 이미 포함하는지"""
        if since is None or entry["exhausted"]:
            return True
        return entry["since"] is not None and entry["since"] <= since

    async def _load_overseas_daily(self, symbol: str, exchange: str, since: date | None) -> dict:
        by_date: dict[str, dict] = {}
        floor = since.isoformat() if since else None
        until = ""
        exhausted = False  # 더 과거 일봉이 없음 (상장일까지 모두 받음)
        partial = False  # 이어 조회 도중 실패해서 받은 데까지만 사용
        for page in range(OVERSEAS_DAILY_MAX_PAGES if since else 1):
            if page:
                await asyncio.sleep(self.overseas_page_pause)
            try:
                rows = await self._overseas_daily_page(symbol, exchange, until)
            except KisMinuteError:
                if page == 0:
                    raise
                await asyncio.sleep(self.overseas_retry_pause)
                try:
                    rows = await self._overseas_daily_page(symbol, exchange, until)
                except KisMinuteError:
                    partial = True
                    break
            fresh = [row for row in rows if row["date"] not in by_date]
            if not fresh:
                exhausted = True
                break
            by_date.update((row["date"], row) for row in fresh)
            oldest = min(row["date"] for row in fresh)
            if floor is None or oldest <= floor:
                break
            until = (date.fromisoformat(oldest) - timedelta(days=1)).strftime("%Y%m%d")
        return {
            # 도중에 실패한 결과는 1분만 보관해서 곧 다시 시도한다
            "expires": time.monotonic() + (60 if partial else 600),
            "rows": sorted(by_date.values(), key=lambda row: row["date"]),
            "since": since,
            "exhausted": exhausted,
        }

    async def _overseas_daily_page(self, symbol: str, exchange: str, until: str = "") -> list[dict]:
        """해외주식 기간별시세 1회 조회. until(YYYYMMDD)까지의 일봉 최대 100개, 비우면 가장 최근 일봉."""
        token = await self._access_token()
        try:
            response = await self.client.get(
                "/uapi/overseas-price/v1/quotations/dailyprice",
                headers={
                    "authorization": f"Bearer {token}",
                    "appkey": self.app_key,
                    "appsecret": self.app_secret,
                    "tr_id": "HHDFS76240000",
                    "custtype": "P",
                },
                params={"AUTH": "", "EXCD": exchange, "SYMB": symbol, "GUBN": "0", "BYMD": until, "MODP": "1"},
            )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise KisMinuteError(f"한국투자 해외주식 일봉 조회 실패: {exc}") from exc
        if str(payload.get("rt_cd")) != "0":
            raise KisMinuteError(payload.get("msg1") or "한국투자 해외주식 일봉 응답 오류")
        rows = []
        for raw in payload.get("output2") or []:
            date_value = str(raw.get("xymd") or raw.get("stck_bsop_date") or "")
            if len(date_value) != 8:
                continue
            try:
                day = date.fromisoformat(f"{date_value[:4]}-{date_value[4:6]}-{date_value[6:]}")
                rows.append(
                    {
                        "date": day.isoformat(),
                        "open": float(raw.get("open") or 0),
                        "high": float(raw.get("high") or 0),
                        "low": float(raw.get("low") or 0),
                        "close": float(raw.get("clos") or raw.get("last") or 0),
                        "volume": int(float(raw.get("tvol") or 0)),
                    }
                )
            except (TypeError, ValueError):
                continue
        return [row for row in rows if row["close"] > 0]

    def cached_quote(self, symbol: str) -> dict | None:
        """이미 받아 둔 분봉이 있으면 지금 재생 위치의 시세 (API를 새로 부르지 않음, 종목 목록 표시용)"""
        cached = self._cache.get(symbol)
        if not self.enabled or not cached or cached[0] <= time.monotonic():
            return None
        return self._quote_at(symbol, cached[1])

    async def replay_quote(self, symbol: str) -> dict | None:
        if not self.enabled:
            return None
        return self._quote_at(symbol, await self.minutes(symbol))

    def _quote_at(self, symbol: str, rows: list[dict]) -> dict:
        index = int(time.time() / self.interval) % len(rows)
        row = dict(rows[index])
        previous = rows[index - 1]["price"] if index else rows[0]["open"]
        row.update({
            "symbol": symbol,
            "change": row["price"] - previous,
            "change_pct": (row["price"] / previous - 1) * 100 if previous else 0,
            "replay_index": index,
            "replay_total": len(rows),
        })
        return row
