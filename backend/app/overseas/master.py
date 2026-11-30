"""한국투자증권 공식 미국주식 종목 마스터 파일 조회."""

import asyncio
import csv
import io
import time
import zipfile

import httpx

MASTER_URL = "https://new.real.download.dws.co.kr/common/master/{code}mst.cod.zip"
EXCHANGES = {"nas": "NAS", "nys": "NYS", "ams": "AMS"}


class OverseasMaster:
    def __init__(self) -> None:
        self._expires = 0.0
        self._rows: list[dict] = []
        self._lock = asyncio.Lock()

    @staticmethod
    def parse(content: bytes, exchange: str) -> list[dict]:
        text = content.decode("cp949", errors="replace")
        rows = []
        for fields in csv.reader(io.StringIO(text), delimiter="\t"):
            if len(fields) < 9:
                continue
            symbol, korean_name, english_name = fields[4].strip(), fields[6].strip(), fields[7].strip()
            security_type = fields[8].strip()
            if not symbol or security_type != "2":
                continue
            rows.append(
                {
                    "symbol": symbol,
                    "name": korean_name or english_name or symbol,
                    "english_name": english_name,
                    "exchange": exchange,
                }
            )
        return rows

    async def _load(self) -> list[dict]:
        if self._rows and self._expires > time.monotonic():
            return self._rows
        async with self._lock:
            if self._rows and self._expires > time.monotonic():
                return self._rows
            collected = []
            async with httpx.AsyncClient(timeout=15, follow_redirects=True) as client:
                for code, exchange in EXCHANGES.items():
                    response = await client.get(MASTER_URL.format(code=code))
                    response.raise_for_status()
                    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
                        filename = next(name for name in archive.namelist() if name.lower().endswith(".cod"))
                        collected.extend(self.parse(archive.read(filename), exchange))
            self._rows = collected
            self._expires = time.monotonic() + 24 * 3600
            return self._rows

    async def search(self, query: str = "", exchange: str = "", limit: int = 20) -> list[dict]:
        rows = await self._load()
        needle = query.strip().casefold()
        found = [
            row
            for row in rows
            if (not exchange or row["exchange"] == exchange)
            and (
                not needle
                or needle in row["symbol"].casefold()
                or needle in row["name"].casefold()
                or needle in row["english_name"].casefold()
            )
        ]
        found.sort(key=lambda row: (not row["symbol"].casefold().startswith(needle), row["symbol"]))
        return found[:limit]

    async def get(self, symbol: str) -> dict | None:
        symbol = symbol.upper()
        return next((row for row in await self._load() if row["symbol"] == symbol), None)

